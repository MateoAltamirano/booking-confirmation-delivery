/** Shows enough of an email address for its owner to recognise it: ana@example.com becomes a***@example.com. */
export function maskContact(contact: string): string {
  return `${contact[0]}***${contact.slice(contact.lastIndexOf('@'))}`;
}
