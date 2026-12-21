import { test, expect, jest } from '@jest/globals';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import {
  collectDirectory,
  matchDirectory,
  verifiedActors,
  WorkloadDirectory,
} from '../services/workloadDirectory.js';
import Organization from '../models/organizationModel.js';
import Team from '../models/team.js';
import User from '../models/user.js';
import { MailItem, MailCursor } from '../models/outlookMail.js';
import SavedBrief from '../models/workPatternBrief28.js';
import { syncMailOrg } from '../services/outlookMailSync.js';
import { readMailSeries } from '../services/outlookMailEvidence.js';
import { previewRollingBrief } from '../services/workPatternBrief28.js';
import { renderWorkPatternBrief28Email } from '../services/workPatternBrief28Email.js';
import { completedReportingWeek } from '../utils/reportingPeriods.js';
jest.setTimeout(120000);
test('synthetic Graph to Mongo to team and weekly HTML without dispatch, preserving checkpoints on partial failure', async () => {
  const mongo = await MongoMemoryServer.create();
  const saved = { ...process.env };
  try {
    await mongoose.connect(mongo.getUri());
    const now = new Date(),
      zone = 'Europe/Tallinn';
    const { periodEnd } = completedReportingWeek(now, zone);
    const eventTime = new Date(+periodEnd - 60000);
    const org = await Organization.create({
      domain: 'company.test',
      name: 'Testing',
      settings: {
        timezone: zone,
        rollingWorkPatternBriefEnabled: true,
        reportLanguage: 'et',
        minTeamSize: 2,
      },
      integrations: {
        microsoft: {
          tenantId: 'tenant',
          applicationConsentTenantId: 'tenant',
          scope: 'both',
          applicationConsentStatus: 'connected',
          applicationConsentVerifiedAt: now,
        },
      },
    });
    const orgId = org._id,
      team = await Team.create({ orgId, name: 'Operations' });
    const dir = [];
    for (const name of ['Jane Archer', 'John Hunt']) {
      const email = name.toLowerCase().replace(' ', '.') + '@company.test';
      const id = 'id' + dir.length;
      dir.push({ id, userType: 'Member', accountEnabled: true, mail: email });
      await User.create({
        name,
        email,
        accountStatus: 'pending',
        teamId: team._id,
        orgId,
        externalIds: { microsoftUserId: id },
        role: 'team_member',
      });
    }
    process.env.MS_APP_CLIENT_ID = 'app';
    const token =
      'header.' +
      Buffer.from(
        JSON.stringify({
          tid: 'tenant',
          appid: 'app',
          aud: 'https://graph.microsoft.com',
          exp: Math.ceil(+now / 1000) + 3600,
          roles: ['User.Read.All', 'Mail.ReadBasic.All'],
        })
      ).toString('base64url') +
      '.signature';
    const api = {
      getToken: async () => token,
      directory: async () => dir,
      pages: async (url) => {
        const user = dir.find((u) => url.includes('/' + u.id + '/'));
        const outgoing = new URL(url).searchParams.get('$filter').startsWith('sentDateTime');
        const address = (a) => ({ emailAddress: { address: a } });
        return [
          {
            id: 'private',
            internetMessageId: 'private',
            conversationId: 'private',
            from: address(outgoing ? user.mail : 'guest@example.com'),
            toRecipients: [address('guest@example.com')],
            isDraft: false,
            receivedDateTime: eventTime,
            sentDateTime: eventTime,
          },
        ];
      },
    };
    delete process.env.OUTLOOK_MAIL_METADATA_ORG_IDS;
    expect((await syncMailOrg(org, now, api)).status).toBe('disabled');
    process.env.OUTLOOK_MAIL_METADATA_ORG_IDS = orgId + ':tenant:probe';
    const probe = jest.fn(async () => true);
    expect(await syncMailOrg(org, now, { ...api, pages: probe })).toEqual({status: 'probe_ok'});
    expect(probe).toHaveBeenCalledTimes(1);
    expect(await MailItem.countDocuments()).toBe(0);
    expect(await MailCursor.countDocuments()).toBe(0);
    process.env.OUTLOOK_MAIL_METADATA_ORG_IDS = orgId + ':tenant:90';
    for (let i = 0; i < 6; i++)
      expect(await syncMailOrg(org, new Date(+now + i * 1000), api)).toMatchObject({
        status: 'ok',
        success: 2,
      });
    const rows = await MailItem.find({}).lean();
    expect(rows).toHaveLength(4);
    expect(JSON.stringify(rows)).not.toMatch(/@|private|subject|body/i);
    const metrics = await readMailSeries(orgId, { teamId: team._id, now });
    expect(Object.fromEntries(metrics.map((m) => [m.key, m.current]))).toMatchObject({
      email_sent: 2, email_received: 2, email_after_hours: 100,
      email_weekend: 2, email_external: 100, email_response_minutes: null,
    });
    expect(await readMailSeries(orgId, { teamId: new mongoose.Types.ObjectId(), now })).toEqual([]);
    const check = { getToken: api.getToken, pages: async () => dir };
    const proof = await collectDirectory(org, check);
    expect(proof.members).toHaveLength(2);
    expect(JSON.stringify(proof)).not.toMatch(/@|Jane Archer|id0|id1/);
    await WorkloadDirectory.create({ _id: orgId, ...proof });
    expect(await verifiedActors(org)).toHaveLength(2);
    await expect(collectDirectory(org, { ...check, pages: async () => [] })).rejects.toThrow(
      'unavailable'
    );
    const report = await previewRollingBrief(org, periodEnd);
    const mail = renderWorkPatternBrief28Email(report);
    expect(mail.html).toContain('Outlook · saadetud kirjad');
    expect(mail.html).not.toMatch(/private|@company.test|Jane Archer/);
    expect(await SavedBrief.countDocuments()).toBe(0);
    const checkDisabled = await collectDirectory(org, {
      ...check,
      pages: async () => [dir[0], { ...dir[1], accountEnabled: false }],
    });
    expect(checkDisabled.excluded.disabled).toBe(1);
    expect(checkDisabled.members).toHaveLength(1);
    await WorkloadDirectory.updateOne({ _id: orgId }, { $set: checkDisabled });
    expect(await verifiedActors(org)).toHaveLength(1);
    expect(await User.countDocuments({ orgId, accountStatus: 'pending' })).toBe(2);
    // An analytics-disabled team is outside mail scope. A missing mailbox in
    // an enabled team must still block the organisation total.
    const outside = await Team.create({ orgId, name:'Out of scope', analyticsEnabled:false });
    await User.create({
      orgId, name:'Taylor Example', email:'taylor.example@company.test',
      accountStatus:'pending', teamId:outside._id,
      externalIds:{ microsoftUserId:'id2' }, role:'team_member'
    });
    const covered = await readMailSeries(orgId, { now });
    expect(covered.find(m => m.key === 'email_sent')).toMatchObject({population:2,current:2});
    expect(await readMailSeries(orgId, { teamId: outside._id, now })).toEqual([]);
    await Team.updateOne({ _id:outside._id }, { $set:{ analyticsEnabled:true } });
    expect(await readMailSeries(orgId, { now })).toEqual([]);
    await Team.updateOne({ _id:outside._id }, { $set:{ isActive:false } });
    expect((await readMailSeries(orgId,{now}))[0].population).toBe(2);
    await Team.updateOne({ _id:team._id }, { $set:{ analyticsEnabled:false } });
    expect(await readMailSeries(orgId,{teamId:team._id,now})).toEqual([]);
    await Team.updateOne({ _id:team._id }, { $set:{ analyticsEnabled:true } });
    const cursor = await MailCursor.findOne().lean();
    await syncMailOrg(org, new Date(+now + 10000), {
      ...api,
      pages: async () => {
        throw new Error('partial');
      },
    });
    expect((await MailCursor.findById(cursor._id)).until).toEqual(cursor.until);
    expect(await readMailSeries(orgId, { teamId: team._id, now })).toEqual([]);
  } finally {
    process.env = saved;
    await mongoose.disconnect();
    await mongo.stop();
  }
});

test('workload membership never promotes unknown, disabled, service, guest or duplicated identities', () => {
  const org = { domain: 'company.test', integrations: { microsoft: { tenantId: 'tenant' } } };
  const directory = Array.from({ length: 6 }, (_, i) => ({
    id: String(i),
    userType: 'Member',
    accountEnabled: true,
  }));
  directory[0].userType = 'Guest';
  directory[1].accountEnabled = false;
  directory[2].employeeType = 'Service Account';
  directory[3].accountEnabled = null;
  const users = Array.from({ length: 7 }, (_, i) => ({
    _id: String(i),
    name: 'Jane Archer',
    email: 'jane' + i + '@company.test',
    accountStatus: 'pending',
    externalIds: { microsoftUserId: String(i) },
  }));
  users.push({ ...users[4], _id: '8' });
  const proof = matchDirectory(org, users, directory);
  expect(proof.excluded).toEqual({ guest: 1, disabled: 1, missing: 1, other: 4 });
  expect(proof.members.map((m) => m.userId)).toEqual(['5']);
});

test('Graph backs off when Retry-After is absent and defers long throttles', async () => {
  const { fetchGraphCollection } = await import('../services/coreIntegrationAdapters.js');
  const orig = global.fetch;
  const timer = jest.spyOn(global, 'setTimeout').mockImplementation((fn) => fn());
  try {
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 503, headers: { get: () => null } })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ value: [] }) });
    await fetchGraphCollection('https://graph.microsoft.com/v1.0/users', 'test');
    expect(timer).toHaveBeenCalledWith(expect.any(Function), 500);
    global.fetch = jest
      .fn()
      .mockResolvedValue({
        ok: false,
        status: 429,
        headers: { get: () => '120' },
        text: async () => '',
      });
    await expect(
      fetchGraphCollection('https://graph.microsoft.com/v1.0/users', 'test')
    ).rejects.toMatchObject({ status: 429 });
    expect(global.fetch).toHaveBeenCalledTimes(1);
  } finally {
    global.fetch = orig;
    timer.mockRestore();
  }
});
