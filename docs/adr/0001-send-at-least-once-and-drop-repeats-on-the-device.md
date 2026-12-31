# Send at least once, and drop repeats on the guest device

Amended by [ADR 0002](0002-let-the-provider-drop-repeats-on-sms-and-email.md): SMS and email are now the channels, and their provider drops the repeats.

We must keep trying until a confirmation is acknowledged, and the guest must never receive it twice. When an acknowledgement is lost, the server cannot tell that apart from a confirmation that never arrived, so no server-side rule can satisfy both. We therefore let the server send more than once, give every attempt of a delivery the same delivery ID, and make the guest device show the first copy, drop the rest and acknowledge them all.

## Considered Options

- **Send once and never repeat**: rejected, because a lost confirmation would never reach the guest.
- **Email or SMS as the channel**: rejected, because an inbox cannot drop repeats. Every lost acknowledgement would become a second message.
- **Treat a successful push as delivered**: rejected, because it only proves that something accepted the message, not that the guest's device received it.

## Consequences

- The guest device is part of the guarantee. It has to remember which deliveries it has shown, even across restarts, so it saves a confirmation before acknowledging it.
- What the guest sees is that saved inbox. If the device crashes right after saving, the confirmation is there when it starts again, even if no notification ever popped up.
- Any new channel needs a receiver that can recognise a repeated delivery ID.
