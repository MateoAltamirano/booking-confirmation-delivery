/** What the server hands to a messaging provider. */
export type Confirmation = Readonly<{
  /** The same for every attempt, so that the provider can recognise a repeat. */
  deliveryId: string;
  confirmationCode: string;
  reservationId: string;
  /** The email address or phone number that it goes to. */
  guest: string;
  /** The guest may have an earlier code, sent to another contact, that no longer works. */
  replacesEarlierCode: boolean;
}>;
