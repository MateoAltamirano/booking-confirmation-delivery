/** A contact is an email address or a phone number, and that decides how its confirmation travels. */
export function channelOf(contact: string): 'sms' | 'email' {
  return contact.includes('@') ? 'email' : 'sms';
}

/**
 * Shows enough of a contact for its owner to recognise it:
 * ana@example.com becomes a***@example.com, and +59171234567 becomes ***67.
 */
export function maskContact(contact: string): string {
  if (channelOf(contact) === 'sms') return `***${contact.slice(-2)}`;
  return `${contact[0]}***${contact.slice(contact.lastIndexOf('@'))}`;
}
