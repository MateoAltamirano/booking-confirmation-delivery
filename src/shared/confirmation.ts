/** What the server pushes to a guest device. */
export type Confirmation = Readonly<{
  /** The same for every attempt, so that the device can recognise a repeat. */
  deliveryId: string;
  confirmationCode: string;
  reservationId: string;
  guest: string;
}>;
