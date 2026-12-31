# Replace the code when the contact changes

A guest can change their contact before the confirmation is acknowledged. The code must then go to the new contact only, and the guest must still never receive the same confirmation twice. We cannot know whether the old contact already has the code, because acknowledgements get lost, and we cannot stop a message that is on its way. So a contact change replaces the whole confirmation: the booking gets a new code and a new delivery ID, and the old code stops working in the same step.

## Considered Options

We tried each option with a lost acknowledgement, a late one, and a message that was still on its way. The result was the same in all three cases.

| Option | Old contact has | New contact has |
| --- | --- | --- |
| Keep the code and the delivery ID | a working code | nothing, because the provider takes it for a repeat, although the booking counts as delivered |
| Keep the code, with a new delivery ID | a working code | the same code, so the guest got it twice |
| **New code and new delivery ID** | a code that no longer works | the only working code |

If SMS and email go through different providers, a change from one to the other makes the first option end like the second.

## Consequences

- A guest may see two messages with different codes, and the old one can arrive last. So the new one says that any other code for the booking no longer works.
- A replaced code gets the same answer as one that never existed, and it is never given to another booking. Otherwise an old message could open a stranger's booking.
- An acknowledgement for a replaced confirmation changes nothing.
- Every change creates a new code, even if the old one was never sent. One rule without exceptions also covers an attempt that is under way.
