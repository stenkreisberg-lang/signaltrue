import { test, expect, jest } from '@jest/globals';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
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
    expect(metrics.map((m) => m.current)).toEqual([2, 2, 100, 2, 100]);
    expect(await readMailSeries(orgId, { teamId: new mongoose.Types.ObjectId(), now })).toEqual([]);
    const report = await previewRollingBrief(org, periodEnd);
    const mail = renderWorkPatternBrief28Email(report);
    expect(mail.html).toContain('Outlook · saadetud kirjad');
    expect(mail.html).not.toMatch(/private|@company.test|Jane Archer/);
    expect(await SavedBrief.countDocuments()).toBe(0);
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
