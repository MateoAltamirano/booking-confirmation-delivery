# Booking Confirmation Delivery

A booking gets a confirmation code, and the server keeps trying until the guest's device acknowledges it. The guest sees the confirmation once, even when messages or acknowledgements get lost, or the server is killed halfway.

```mermaid
sequenceDiagram
    participant B as Booking system
    participant S as Server
    participant G as Guest device
    B->>S: POST /bookings
    Note over S: save the booking<br/>and its code
    S-->>B: 201, without the code
    loop until acknowledged
        Note over S: save the attempt and<br/>when the next one is due
        S->>G: confirmation, always with<br/>the same delivery ID
        Note over G: save it, and show it<br/>only if it is new
        G->>S: POST /acknowledgements
    end
    Note over S: save it as delivered
```

## HOW TO RUN

You need Node 22.18 or newer. There is no build step.

```sh
npm install
npm run demo   # the whole story in 12 seconds: offline device, killed server, lost acknowledgements
npm test       # 75 tests in about 10 seconds
```

To try it by hand, start the two programs in separate terminals:

```sh
npm start              # the server, on port 3000
npm run guest-device   # the simulated guest devices, on port 4000
```

```sh
# Take Ana's device offline, book, and see the server keep trying
curl -X PUT localhost:4000/devices/ana@example.com -H 'content-type: application/json' -d '{"mode":"offline"}'
curl -X POST localhost:3000/bookings -H 'content-type: application/json' -d '{"reservationId":"R123","guest":"ana@example.com"}'
curl localhost:3000/bookings/R123

# Bring it back online (or try "losing-acknowledgements"), and the guest-device terminal shows the code
curl -X PUT localhost:4000/devices/ana@example.com -H 'content-type: application/json' -d '{"mode":"online"}'
curl localhost:3000/a2b34   # use the code from that terminal
```

You can kill either program at any point and start it again. Bookings and inboxes are kept in `data/`. The server's settings are environment variables, listed in [config.ts](src/server/config.ts).

| Request | Used by | Answer |
| --- | --- | --- |
| `POST /bookings` | Booking system | `201` with the delivery status, never the code. `200` if repeated, `409` if the contact differs |
| `POST /acknowledgements` | Guest device | `204`, also when repeated or late |
| `POST /reconnections` | Guest device | `204`, whether or not the guest has a booking |
| `GET /:code` | Guest | The booking, with the contact masked |
| `GET /bookings/:reservationId` | Support staff | Delivery status, attempts and whether it is overdue, never the code |
| `GET /metrics` | Monitoring | How many confirmations are pending, overdue and delivered |
| `GET /healthz` | Hosting platform | `200` while the server is running |

## HOW IT WORKS

**Never give up, but never twice.** When an acknowledgement gets lost, the server cannot tell that apart from a confirmation that never arrived. No server can promise both on its own. So the server may send a confirmation several times, always with the same delivery ID, and the guest's device shows it once and drops the repeats. That is why the channel is a webhook to a device and not an email: an inbox cannot drop repeats. ([Decision record](docs/adr/0001-send-at-least-once-and-drop-repeats-on-the-device.md))

**The protocol.** The server pushes the confirmation code, reservation ID, contact and delivery ID to the device's webhook as JSON. A successful push only proves that something accepted the message, so it does not count. The device saves the confirmation and then sends the delivery ID to `POST /acknowledgements`, and only that ends the delivery. The ID is random, so nobody else can acknowledge a confirmation by guessing.

**One rule for every failure.** Before each attempt, the server saves when the next one is due, and only then sends. If no acknowledgement arrives by then, for whatever reason, the delivery is due again. Offline devices, lost acknowledgements and server crashes need no code of their own. The waits are 5, 10, 20 and 40 seconds, then 60 each time, varied by up to 20% so that devices are not all retried at once.

**No waiting after coming back online.** When a device reports that it is back, everything pending for its guest becomes due right away. Anyone could send that report, so it can only bring an attempt forward, and never within 4 seconds of the last one. Repeating it cannot flood a device. If the report gets lost, the waits above still apply.

**Unique codes without relying on luck.** There are 28.6 million codes, but a repeat is more likely than not after only about 6,300 bookings. So a code is checked and saved in a single step, and steps run one at a time.

**A file that survives crashes.** Reads and writes are asynchronous, so changes wait in line and never overwrite each other. Each one writes a new file and renames it over the old one, so a crash leaves one or the other, never half of one. On my Mac mini a save takes about 13 ms with 10,000 bookings and 90 ms with 100,000, so the file can take about 75 or 11 changes per second. That is the point where I would move to a database.

**The code is a weak password.** Lookups are limited to 30 per minute for each IP address. Even so, someone trying random codes would hit one of 10,000 bookings about every hour and a half. That is why a lookup masks the contact, and why codes never appear in logs or in the reply to the booking system.

Good places to start reading: the rules in [bookings.ts](src/server/bookings.ts), the attempts in [dispatcher.ts](src/server/dispatcher.ts) and the storage in [durable-file.ts](src/shared/durable-file.ts). The words used in the code are defined in the [glossary](GLOSSARY.md).

## EXTRAS

- **A demo** that plays the whole story with real processes, including a server killed with `kill -9`.
- **A [chaos test](test/chaos.test.ts)** that puts 200 guests through random losses, duplicated messages and simulated server crashes, then checks that each one got exactly one confirmation. Any run can be repeated from its seed.
- **No waiting after coming back online**, because the device reports that it is back.
- **A support view and counts for monitoring**, so that an overdue confirmation gets noticed.
- **Limited lookups, masked contacts and logs without codes.**
- **A clean stop.** On Ctrl+C the server finishes the attempts in progress, and never takes longer than 5 seconds.
- **CI** that runs the type check, the tests and the demo on Node 22, 24 and 26. When I published this, GitHub was [not starting jobs for many accounts](https://github.com/orgs/community/discussions/216825), so the checks may still show as waiting. The same steps pass on Linux in Docker with all three versions.

## ASSUMPTIONS

- A reservation has one booking and one contact, which is an email address as in the brief's example. The same request again returns the same booking. A different contact is refused, because silently sending a code to someone else is worse than an error.
- "Received" means shown by the guest's device. "Delivered" means its acknowledgement reached us. A successful push proves neither.
- There is no last attempt. After 10 minutes a delivery is flagged as overdue so that a person can step in, and the server still keeps trying.
- A device can report that it is back online, as an app on the guest's phone could. If that report gets lost, the guest may wait up to 72 seconds for the next attempt.
- Only internal systems can reach the booking, support and metrics routes. The server listens on localhost unless `HOST` says otherwise.
- One server process owns the data file.
- Codes use lowercase letters and digits without look-alikes (0/o, 1/l/i). Guests can also type them in upper case.
- Fields we do not need are ignored and not stored.

## NOT BUILT

- **Authentication** on the internal routes. This is the first thing I would add before going live.
- **A user interface.** The brief makes it optional and cares more about the delivery logic.
- **Email or SMS.** They cannot drop repeats, so "never twice" would no longer hold.
- **A database and several servers.** The brief rules out a database. In Postgres, the rules would become unique constraints on the code and the reservation, and `FOR UPDATE SKIP LOCKED` to pick due attempts. Until then, nothing stops a second server from opening the same file, and the two would overwrite each other's changes.
- **Rate limiting behind a proxy.** All guests would share one limit until Fastify's `trustProxy` is set up for that proxy.
- **Protection against clock changes.** If the server's clock is set back, pending deliveries wait that much longer.
- **Changing a contact, cancelling a booking, deleting old data and reusing codes.** The brief does not mention them, and each one needs its own rules.
- **A Docker image and API documentation pages.** `npm install` is enough to run it, and the table above covers all seven routes.

## AI LOG

I used Claude Code (Claude Opus 5.6) for the whole challenge.

- **Decisions:** Claude and I worked through them together before the build started. Over two rounds we settled 14 questions, such as what "received" means, what happens when a reservation is posted twice, and when to stop trying. We wrote the result down as a spec. What is worth keeping from it is in this README, the glossary and the decision record. Later, Claude suggested one more extra, the report that a device is back online, and I decided to add it.
- **Code:** Claude wrote the code and the tests, mostly tests first, following that spec.
- **What I changed:** Claude proposed testing only through the HTTP interface and with real processes. I asked for unit tests as well, because they make it easier to find the cause of a failure. The commits carry only my name, so this section is where Claude's part is disclosed.

Things that looked right but were wrong, and what caught them:

| What looked right | What was wrong | Caught by |
| --- | --- | --- |
| Storing bookings in an append-only log | Replacing the whole file is fast enough and much simpler | Measuring both |
| "A save takes 40 ms with 100,000 bookings" | That was a prototype. The real code takes about twice as long | Measuring the real code |
| A passing test for "nothing is listening" | It passed because `fetch` blocks port 1, not because nothing was listening | Reading the test again |
| A clean shutdown | The server stopped listening before its last attempts were acknowledged, and one stuck client could keep it running forever | A second AI reviewer with no knowledge of our reasoning, which had to reproduce every finding |
| A passing test for crashes during a save | It often passed even when the file was overwritten in place | Breaking the code on purpose |

To check the tests themselves, Claude broke the code on purpose in 51 different ways. Each one now makes a test fail.

## TIME SPENT

**3 h 15 min** on 30 December 2026, counted from 11:42 without subtracting pauses.

| Work | Time |
| --- | --- |
| Design decisions and spec | 50 min |
| First complete version, with tests and demo | 11 min |
| Checks and independent AI review | 33 min |
| Fixes and README | 21 min |
| Last checks and publishing | 31 min |
| Extra: a device reports that it is back online | 19 min |
| Publishing the extra, including the wait before it | 30 min |
