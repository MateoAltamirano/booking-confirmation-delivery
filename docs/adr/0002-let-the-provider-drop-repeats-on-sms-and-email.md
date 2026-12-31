# Let the provider drop repeats on SMS and email

Guests now receive their code by SMS or by email. A phone or an inbox shows every message it gets, so it cannot be the receiver that drops repeats, which [ADR 0001](0001-send-at-least-once-and-drop-repeats-on-the-device.md) depends on. The messaging provider in front of it can. Every attempt carries the same delivery ID, the provider sends one message per ID however often we ask, and its acknowledgement ends the delivery.

## Considered Options

- **Stop trying once the provider has accepted a message**: rejected as the only protection. When the answer to an attempt gets lost, we do not know whether it was accepted, and trying again without an ID could send a second message.
- **Let the guest acknowledge by opening a link**: rejected, because it does not prevent repeats, and a guest who ignores the link would look like one who never got the message.

## Consequences

- The provider has to accept an ID that we choose. As of December 2026, Resend (email) and Infobip (SMS) do. Postmark and Amazon SES do not, so with them a lost answer could still cause a second message.
- Real providers forget an ID, the ones I checked within 24 hours. The simulated one never does. Before connecting a real one, the server has to stop sending a message again once it was accepted, and ask for its status instead.
- Providers hold a message while a device is offline. It can arrive long after we sent it, and nothing can call it back.
- For email, an acknowledgement only means that the recipient's mail server accepted the message.
