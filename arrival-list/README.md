# Arrival list

An extra, and not part of the challenge: a small working demo of the day before a guest arrives. Try it at **https://arrival-list-demo.vercel.app**.

## The problem

A guest has paid for a parking spot and arrives late at night, but the front desk has no pass for them. Nobody finds out before the guest does.

## The idea

It is the same rule as in the challenge: something is not done when it is sent, but when the other side confirms it. Here, the other side is the front desk.

- The day before the arrival, the desk gets one link and ticks which keys and parking passes are really there.
- At 6 PM, everything without a tick goes to a person on the host team.
- The guest's phone shows only what the desk has confirmed. "On its way" is not enough.

## The code

Everything is in `index.html`, without a server or a build step. The rules are at the top of the script, and only the desk can mark something as "here". The buildings and the guests are made up, and nothing is sent or saved.

In a real version, the arrivals would come from the reservations, and the messages to the guest would go through the confirmation service in this repository.

As in the rest of this repository, I used Claude Code, and we worked through the decisions together.
