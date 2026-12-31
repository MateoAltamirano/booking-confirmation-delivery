# Let the provider drop repeats on SMS and email

Guests now receive their code by SMS or by email. A phone or an inbox shows every message it gets, so it cannot be the receiver that drops repeats, which [ADR 0001](0001-send-at-least-once-and-drop-repeats-on-the-device.md) depends on. The messaging provider in front of it can. Every attempt carries the same delivery ID, the provider sends one message per ID however often we ask, and its acknowledgement ends the delivery.

## Considered Options

- **Stop trying once the provider has accepted a message**: rejected as the only protection. When the answer to an attempt gets lost, we do not know whether it was accepted, and trying again without an ID could send a second message. A real provider needs both. The simulated one never forgets an ID, so only the ID is built.
- **Let the guest acknowledge by opening a link**: rejected, because it does not prevent repeats, and a guest who ignores the link would look like one who never got the message.

## Consequences

- The provider has to accept an ID that we choose, and use it to drop repeats. As of December 2026, [Resend](https://resend.com/docs/dashboard/emails/idempotency-keys) (email) does, and [Infobip](https://www.infobip.com/docs/developer-resources/api-fundamentals/idempotent-message-sending) (SMS) does once they have activated it for the account. [Postmark](https://postmarkapp.com/support/article/what-is-an-idempotency-key) and [Amazon SES](https://docs.aws.amazon.com/ses/latest/APIReference-V2/API_SendEmail.html) do not, so with them a lost answer could still cause a second message.
- Real providers forget an ID, these two after 24 hours at most, and a repeat does not make them report the arrival again. So before connecting one, the server has to stop sending a message once it was accepted, and ask for its status instead.
- A real provider can also report that a message will never arrive. Only then may another one go out. Its reports come in a format of its own, often signed.
- Providers hold a message while a phone is off. It can arrive long after we sent it, and nothing can call it back.
- For email, an acknowledgement only means that the guest's mail server accepted the message.
