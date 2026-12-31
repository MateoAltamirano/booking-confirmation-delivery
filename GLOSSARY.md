# Booking Confirmation Delivery

Gives every booking a confirmation code and keeps trying until the guest has received it, exactly once from the guest's point of view.

## Language

### Bookings

**Reservation**:
The stay itself, owned by the upstream booking system and known here only by its reservation ID.
_Avoid_: Order, stay

**Booking**:
Our record of one reservation and the guest to contact about it. A reservation has exactly one booking, however many times it is submitted.
_Avoid_: Reservation (for our own record), order

**Guest**:
The person who made the reservation and must receive its confirmation.
_Avoid_: User, customer, client

**Contact**:
The email address or phone number that a booking's confirmation goes to. A booking has exactly one.
_Avoid_: Recipient, account

**Confirmation Code**:
The five-character code that identifies a booking to its guest. No two bookings share one.
_Avoid_: Token, reference, booking ID

### Delivery

**Confirmation**:
The message that gives a guest their confirmation code. A booking has exactly one.
_Avoid_: Notification

**Channel**:
How a confirmation travels: by SMS to a phone number, or by email to an email address.
_Avoid_: Transport, medium

**Provider**:
The messaging service that carries confirmations over a channel. It sends one message per delivery, however many attempts it gets, and acknowledges it.
_Avoid_: Gateway, vendor, carrier

**Guest Device**:
The phone or inbox on which the guest reads a confirmation. It can neither recognise a repeat nor acknowledge anything.
_Avoid_: Client, receiver, subscriber

**Delivery**:
The whole effort to get one confirmation to its guest, from the first attempt until it is acknowledged.
_Avoid_: Send, attempt

**Attempt**:
One try at handing a confirmation to the provider. A delivery can take many.
_Avoid_: Delivery, retry

**Received**:
Arrived on the guest device. A confirmation is received once, however many attempts it takes.
_Avoid_: Sent, delivered

**Acknowledgement**:
The provider's statement that the confirmation was received.
_Avoid_: Receipt, response, callback

**Reconnection**:
The guest device's statement that it is back online. It makes its guest's pending deliveries due right away.
_Avoid_: Ping, heartbeat, check-in

**Pending**:
Said of a delivery that has not been acknowledged yet.
_Avoid_: Sent, in progress, failed

**Delivered**:
Said of a delivery whose acknowledgement has reached us. A successful attempt alone does not count.
_Avoid_: Sent, received

**Overdue**:
Said of a pending delivery that has gone unacknowledged long enough for a person to step in. Attempts continue.
_Avoid_: Failed, expired, dead
