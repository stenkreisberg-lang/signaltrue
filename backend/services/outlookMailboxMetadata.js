import { createHash } from 'node:crypto';

// Only explicit tenant opt-in and the least-privilege application role permit collection.
export function canCollectOutlookMail(enabled, roles) {
  return enabled === true && Array.isArray(roles) && roles.includes('Mail.ReadBasic.All');
}
const hash = (orgId, value) => createHash('sha256').update(String(orgId) + ':' + String(value)).digest('hex');

export async function collectOutlookMailboxMetadata({ orgId, user, since, until, fetchCollection }) {
  const msId = user.externalIds?.microsoftUserId;
  if (!msId) return [];
  const result = [];
  for (const [folder, field, eventType] of [
    ['sentitems', 'sentDateTime', 'email_sent'],
    ['inbox', 'receivedDateTime', 'email_received'],
  ]) {
    const url = new URL('https://graph.microsoft.com/v1.0/users/' + encodeURIComponent(msId) + '/mailFolders/' + folder + '/messages');
    url.searchParams.set('$select', 'id,internetMessageId,conversationId,' + field + ',isDraft');
    url.searchParams.set('$filter', field + ' ge ' + since.toISOString() + ' and ' + field + ' lt ' + until.toISOString());
    url.searchParams.set('$top', '100');
    const messages = await fetchCollection(url.toString());
    for (const message of messages) {
      const timestamp = new Date(message[field]);
      if (message.isDraft || !message.id || !(timestamp >= since && timestamp < until)) continue;
      const messageKey = hash(orgId, message.internetMessageId || message.id);
      result.push({
        orgId, source: 'microsoft-outlook', eventType,
        actorUserId: user._id, teamId: user.teamId || null,
        externalId: 'outlook-mail-' + eventType + '-' + hash(orgId, String(user._id) + ':' + messageKey),
        timestamp, privacyLevel: 'metadata_only',
        metadata: {
          messageIdHash: messageKey,
          ...(message.conversationId ? { threadIdHash: hash(orgId, String(user._id) + ':' + message.conversationId) } : {}),
        },
      });
    }
  }
  return result;
}
