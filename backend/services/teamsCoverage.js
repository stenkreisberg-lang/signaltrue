// Access tokens establish permission. A completed page sequence establishes one
// read. Neither is evidence for an entire week or a count of active employees.
function scope(attempted, read, failures) {
  if (failures.some((n) => n > 0)) return 'partial';
  if (
    !Number.isSafeInteger(attempted) ||
    attempted <= 0 ||
    !Number.isSafeInteger(read) ||
    read < 0 ||
    read > attempted
  )
    return 'unverified';
  return read === attempted ? 'complete' : 'partial';
}

export function teamsPollEvidence(coverage = {}) {
  const c = coverage || {};
  const errors = c.errorCategories || {};
  const membership = scope(c.attemptedUsers, c.syncedUsers, [c.skippedUsers]);
  const messages = scope(c.teamsDiscovered, c.teamsRead, [
    c.teamsSkipped,
    errors.channelMetadata,
    errors.teamMessages,
  ]);
  const channels = [membership, messages].includes('partial')
    ? 'partial'
    : membership === 'complete' &&
        messages === 'complete' &&
        errors.channelMetadata === 0 &&
        errors.teamMessages === 0
      ? 'complete'
      : 'unverified';
  const chat = scope(c.chatAttemptedUsers, c.chatSyncedUsers, [c.chatFailedUsers]);
  return {
    channels,
    chat,
    partial: channels === 'partial' || chat === 'partial',
    chatRead: c.chatAttemptedUsers > 0 ? (c.chatSyncedUsers ?? null) : null,
    chatAttempted: c.chatAttemptedUsers > 0 ? c.chatAttemptedUsers : null,
    channelMetadataFailures: errors.channelMetadata ?? null,
  };
}

// Fixed categories only. Never log Graph payloads, resource identifiers,
// user data or provider-supplied error strings.
export function countTeamsFailure(counts, operation, error) {
  const status = Number(error?.status);
  let reason = 'other';
  if (status === 401) reason = 'authentication';
  else if (status === 402) reason = 'paymentRequired';
  else if (status === 403) reason = 'forbidden';
  else if (status === 404 || status === 410) reason = 'unavailable';
  else if (status === 400) reason = 'invalidRequest';
  else if (status === 429) reason = 'throttled';
  else if (status >= 500) reason = 'providerFailure';
  else if (error?.code === 'MICROSOFT_GRAPH_PAGE_LIMIT') reason = 'pageLimit';
  else if (error?.name === 'TimeoutError' || status === 408) reason = 'timeout';
  const key = operation + '_' + reason;
  counts[key] = (counts[key] || 0) + 1;
}

// Do not retain free text, display names or attachments while buffering pages.
export function teamsMessageMetadata(m) {
  return {
    id: m.id,
    messageType: m.messageType,
    createdDateTime: m.createdDateTime,
    deletedDateTime: m.deletedDateTime,
    chatId: m.chatId || m.chatIdentity?.chatId,
    channelIdentity: { channelId: m.channelIdentity?.channelId, teamId: m.channelIdentity?.teamId },
    replyToId: m.replyToId,
    from: {
      user: { id: m.from?.user?.id, email: m.from?.user?.email },
      application: Boolean(m.from?.application),
      device: Boolean(m.from?.device),
    },
    mentions: (m.mentions || []).map((item) => ({
      mentioned: { user: { id: item.mentioned?.user?.id } },
    })),
    reactionCount: m.reactions?.length || 0,
    hasAttachment: Boolean(m.attachments?.length),
  };
}
