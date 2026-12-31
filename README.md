# Booking Confirmation Delivery

A booking gets a confirmation code, and the server sends it by SMS or email until its arrival is acknowledged. The guest sees the confirmation once, even when messages or acknowledgements get lost, or the server is killed halfway. If the contact changes before the acknowledgement, only the new one has a code that works.

The contact change in five lines:

1. The contact decides the channel: a phone number gets an SMS, an email address gets an email.
2. Phones and inboxes cannot drop repeats, so the provider does: every attempt carries the same delivery ID.
3. Until the acknowledgement, a contact change replaces the whole confirmation: new code, new delivery ID, new contact only.
4. The old code stops working in the same step, because a message that is on its way cannot be called back.
5. So nobody gets the same confirmation twice, and a late acknowledgement for the old one changes nothing.

```mermaid
sequenceDiagram
    participant B as Booking system
    participant S as Server
    participant P as SMS or email<br/>provider
    participant G as Guest
    B->>S: POST /bookings
    Note over S: save the booking<br/>and its code
    S-->>B: 201, without the code
    loop until acknowledged
        Note over S: save the attempt and<br/>when the next one is due
        S->>P: confirmation, always with<br/>the same delivery ID
        P->>G: one message per delivery ID
        alt the message arrived
            P->>S: POST /acknowledgements
        else the contact changes first
            B->>S: PATCH /bookings/R123
            Note over S: replace the code and the<br/>delivery ID, then start over<br/>with the new contact
            S-->>B: 200, without the code
        end
    end
    Note over S: save it as delivered
```

## HOW TO RUN

You need Node 22.18 or newer. There is no build step.

```sh
npm install
npm run demo
npm test
```

The demo plays the whole story in 12 seconds: a phone that is off, a killed server, a new contact and lost acknowledgements. The 100 tests take about 10 seconds.

To try it by hand, start the server in one terminal, and the simulated providers with all phones and inboxes in another:

```sh
npm start
```

```sh
npm run guest-device
```

In a third one, switch a phone off, book, and see the server keep trying:

```sh
curl -X PUT localhost:4000/devices/+59171234567 -H 'content-type: application/json' -d '{"mode":"offline"}'
curl -X POST localhost:3000/bookings -H 'content-type: application/json' -d '{"reservationId":"R200","guest":"+59171234567"}'
curl localhost:3000/bookings/R200
```

Change the contact to an email address. The second terminal shows a new code, and `localhost:3000/` followed by that code shows the booking:

```sh
curl -X PATCH localhost:3000/bookings/R200 -H 'content-type: application/json' -d '{"guest":"ana@example.com"}'
```

Switch the phone back on. It still gets the old SMS, but that code no longer works:

```sh
curl -X PUT localhost:4000/devices/+59171234567 -H 'content-type: application/json' -d '{"mode":"online"}'
```

In a third mode, `losing-acknowledgements`, messages arrive but their acknowledgements get lost. You can kill either program at any point and start it again. Everything is kept in `data/`, so delete that folder to start over. The server's settings are environment variables, listed in [config.ts](src/server/config.ts).

| Request | Used by | Answer |
| --- | --- | --- |
| `POST /bookings` | Booking system | `201` with the delivery status, never the code. `200` if repeated, `409` if the contact differs |
| `PATCH /bookings/:reservationId` | Booking system | `200` once the contact is changed, also if repeated. `409` if the confirmation is already acknowledged |
| `POST /acknowledgements` | Messaging provider | `204`, also when repeated or late |
| `GET /:code` | Guest | The booking, with the contact masked |
| `GET /bookings/:reservationId` | Support staff | Delivery status, attempts, when the contact changed and whether it is overdue, never the code |
| `GET /metrics` | Monitoring | How many confirmations are pending, overdue and delivered |
| `GET /healthz` | Hosting platform | `200` while the server is running |

## HOW IT WORKS

**Never give up, but never twice.** When an acknowledgement gets lost, the server cannot tell that apart from a confirmation that never arrived. No server can promise both on its own. So the server may send a confirmation several times, always with the same delivery ID, and the messaging provider turns that into one SMS or email. This holds for as long as the provider remembers the ID. The simulated one always does, the real ones I checked for 24 hours at most. ([Decision record](docs/adr/0002-let-the-provider-drop-repeats-on-sms-and-email.md))

**A new contact gets a new confirmation.** A missing acknowledgement does not prove that the old contact has nothing. If the code stayed the same, it would keep working there, and the guest could get it twice. The two messages can arrive in either order, so the new one says that any other code for the booking no longer works. ([Decision record](docs/adr/0003-replace-the-code-when-the-contact-changes.md))

**The protocol.** The server posts the confirmation code, reservation ID, contact and delivery ID to the provider as JSON, and says whether an earlier code is replaced. A success answer only proves that the provider accepted the message, so it does not count. Once the message has arrived, the provider sends the delivery ID to `POST /acknowledgements`, and only that ends the delivery. The ID is random, so nobody else can acknowledge a confirmation by guessing.

**One rule for every failure.** Before each attempt, the server saves when the next one is due, and only then sends. If no acknowledgement arrives by then, for whatever reason, the delivery is due again. Phones that are off, lost acknowledgements and server crashes need no code of their own. The waits are 5, 10, 20 and 40 seconds, then 60 each time, varied by up to 20% so that deliveries are not all retried at once. For a new contact, they start over.

**Unique codes without relying on luck.** There are 28.6 million codes, but a repeat is more likely than not after only about 6,300 bookings. So a code is checked and saved in a single step, and steps run one at a time. A replaced code is never given out again, because an old message could then open someone else's booking.

**A file that survives crashes.** Reads and writes are asynchronous, so changes wait in line and never overwrite each other. Each one writes a new file and renames it over the old one, so a crash leaves one or the other, never half of one. On my Mac mini a save takes about 13 ms with 10,000 bookings and 90 ms with 100,000, so the file can take about 75 or 11 changes per second. That is the point where I would move to a database.

**The code is a weak password.** Lookups are limited to 30 per minute for each IP address. Even so, someone trying random codes would hit one of 10,000 bookings about every hour and a half. That is why a lookup masks the contact, and why codes never appear in logs or in the reply to the booking system.

Good places to start reading: the rules in [bookings.ts](src/server/bookings.ts), the attempts in [dispatcher.ts](src/server/dispatcher.ts) and the storage in [durable-file.ts](src/shared/durable-file.ts). The words used in the code are defined in the [glossary](GLOSSARY.md).

## EXTRAS

- **A demo** that plays the whole story with real processes, including a server killed with `kill -9`.
- **A [chaos test](test/chaos.test.ts)** that puts 200 guests through random losses, duplicated messages, contact changes and simulated server crashes. At the end, each one must have exactly one working code, at the latest contact, and nothing may have arrived twice. Any run can be repeated from its seed.
- **A support view and counts for monitoring**, so that an overdue confirmation gets noticed.
- **Limited lookups, masked contacts and logs without codes.**
- **A clean stop.** On Ctrl+C the server finishes the attempts in progress, and never takes longer than 5 seconds.
- **CI** that runs the type check, the tests and the demo on Node 22, 24 and 26.

## ASSUMPTIONS

- A reservation has one booking, with one contact at a time: an email address, or a phone number in international format. The same booking request again returns the same booking. With a different contact it is refused, because a late repeat could otherwise undo a contact change.
- The booking system changes a contact one request at a time. If two changes cross, the last one to arrive wins.
- "Received" means that the message arrived on the guest's phone or in their inbox. Neither can acknowledge that, so the provider does. For email, it can only say that the guest's mail server accepted the message.
- "Delivered" means that this acknowledgement reached us. Until then, the contact can change.
- While a phone is off, the provider holds the message and delivers it later. Real ones give up after a few days at most.
- There is no last attempt. After 10 minutes, counted from the booking or the last contact change, a delivery is flagged as overdue so that a person can step in, and the server still keeps trying.
- Only internal systems can reach the booking, support and metrics routes. The server listens on localhost unless `HOST` says otherwise.
- One server process owns the data file.
- Codes use lowercase letters and digits without look-alikes (0/o, 1/l/i). Guests can also type them in upper case.
- Fields we do not need are ignored and not stored.

## NOT BUILT

- **Authentication** on the internal routes. This is the first thing I would add before going live, because whoever can change a contact gets the code. Nothing limits how often a contact changes either, and each change sends another message.
- **A user interface.** The brief makes it optional and cares more about the delivery logic.
- **A real provider.** The brief rules out real services. Connecting one takes more than its address, mainly because real providers forget a delivery ID. The [decision record](docs/adr/0002-let-the-provider-drop-repeats-on-sms-and-email.md) lists what is missing.
- **Changing the contact after the acknowledgement.** It is refused with `409`, because the guest may already be using the code. The price is that a mistyped email address cannot be corrected once a stranger's mail server has accepted the message, not even by support. Replacing the code would work there too, but it needs a rule for who may ask.
- **Falling back from SMS to email.** A booking has one contact at a time. A contact change can switch the channel, and it replaces the code.
- **A separate limit for each provider.** They share 100 attempts at a time, so if one stops answering, messages to the other start some seconds later.
- **A database and several servers.** The brief rules out a database. In Postgres, the rules would become unique constraints on the code and the reservation, and `FOR UPDATE SKIP LOCKED` to pick due attempts. Until then, nothing stops a second server from opening the same file, and the two would overwrite each other's changes.
- **Rate limiting behind a proxy.** All guests would share one limit until Fastify's `trustProxy` is set up for that proxy.
- **Protection against clock changes.** If the server's clock is set back, pending deliveries wait that much longer.
- **Cancelling a booking, deleting old data and reusing codes.** The brief does not mention them, and each one needs its own rules.
- **A Docker image and API documentation pages.** `npm install` is enough to run it, and the table above covers all seven routes.

## AI LOG

I used Claude Code (Claude Opus 5.6) for the whole challenge.

- **Decisions:** Claude and I worked through them together before each build started, and wrote the result down as a spec. For the first version we settled 14 questions, such as what "received" means, what happens when a reservation is posted twice, and when to stop trying. For the contact change we settled 12 more, such as whether the code has to change, who drops repeats now, and what a late acknowledgement means. What is worth keeping is in this README, the glossary and the decision records. Claude also suggested an extra for the first version, a report that a device is back online. I added it then and removed it now, because an inbox cannot send such a report.
- **Code:** Claude wrote the code and the tests, mostly tests first, following those specs.
- **What I changed:** Claude proposed testing only through the HTTP interface and with real processes. I asked for unit tests as well, because they make it easier to find the cause of a failure. The commits carry only my name, so this section is where Claude's part is disclosed.

Things that looked right but were wrong, and what caught them:

| What looked right | What was wrong | Caught by |
| --- | --- | --- |
| Storing bookings in an append-only log | Replacing the whole file is fast enough and much simpler | Measuring both |
| "A save takes 40 ms with 100,000 bookings" | That was a prototype. The real code takes about twice as long | Measuring the real code |
| A passing test for "nothing is listening" | It passed because `fetch` blocks port 1, not because nothing was listening | Reading the test again |
| A clean shutdown | The server stopped listening before its last attempts were acknowledged, and one stuck client could keep it running forever | A second AI reviewer with no knowledge of our reasoning, which had to reproduce every finding |
| A passing test for crashes during a save | It often passed even when the file was overwritten in place | Breaking the code on purpose |
| A new test for the contact change that always passed | In about 1 of 200 runs it looked at the wrong booking, because JavaScript lists codes made only of digits first | Two more AI reviewers, again without our reasoning |
| "The guest gets one message", checked by the tests and the demo | They counted saved messages, so they would not have noticed that each repeat was shown | The same reviewers |
| The steps in this README | On a Mac, an apostrophe in a comment kept the terminal from running any of them | The same reviewers |

To check the tests themselves, Claude broke the code on purpose: in 51 ways for the first version, and in 103 for the contact change, which include the earlier ones that still apply. Each one now makes a test fail.

## TIME SPENT

**First version: 3 h 15 min** on 30 December 2026, counted from 11:42 without subtracting pauses.

| Work | Time |
| --- | --- |
| Design decisions and spec | 50 min |
| First complete version, with tests and demo | 11 min |
| Checks and independent AI review | 33 min |
| Fixes and README | 21 min |
| Last checks and publishing | 31 min |
| Extra: a device reports that it is back online | 19 min |
| Publishing the extra, including the wait before it | 30 min |

**Contact change: 2 h 19 min** that evening, counted from 21:19 in the same way.

| Work | Time |
| --- | --- |
| Design decisions and spec | 26 min |
| SMS and email, the contact change, tests and demo | 15 min |
| Checks and README | 15 min |
| Two independent AI reviews | 33 min |
| Fixes and last checks | 14 min |
| My review and publishing, including the wait before it | 36 min |
