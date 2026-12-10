import { captureLoginDestination, resumeLoginDestination } from './loginDestination';

test('preserves the HR invitation section, but no other anchor or query', () => {
  const pathname = '/app/admin/manager-reporting';
  expect(resumeLoginDestination(captureLoginDestination({ pathname, hash: '#invitations' }))).toBe(
    pathname + '#invitations'
  );
  expect(
    resumeLoginDestination(
      captureLoginDestination({ pathname, search: '?to=//outside.test', hash: '#anything' })
    )
  ).toBe(pathname);
});

test('preserves the saved report and exact supported group across login', () => {
  const id = 'a'.repeat(24);
  const pathname = '/app/latest-brief';
  const search = '?report=' + id + '&group=managers&format=email';
  expect(resumeLoginDestination(captureLoginDestination({ pathname, search }))).toBe(
    pathname + '?report=' + id + '&group=managers'
  );
  expect(resumeLoginDestination({ savedReport: id, reportGroup: 'unsupported' })).toBe(
    pathname + '?report=' + id
  );
});

test('does not resume arbitrary URLs or invalid report references', () => {
  expect(captureLoginDestination({ pathname: 'https://outside.test' })).toBeUndefined();
  expect(resumeLoginDestination({ managerInvitations: '/outside', savedReport: 'a/b' })).toBeNull();
});

test('resumes only a dated manager digest anchored to the saved report', () => {
  const pathname = '/app/manager';
  const date = '2026-12-07';
  expect(
    resumeLoginDestination(
      captureLoginDestination({ pathname, search: '?week=' + date, hash: '#saved-report' })
    )
  ).toBe(pathname + '?week=' + date + '#saved-report');
  expect(resumeLoginDestination({ savedManagerWeek: '2026-12-08' })).toBeNull();
  expect(resumeLoginDestination({ savedManagerWeek: '2026-02-30' })).toBeNull();
});
