---
title: Guide
description: How to ask your agent for browser work, with examples you can copy, and how to stay in control.
---

# Guide

How to ask for browser work so it goes right the first time. Not set up yet? Start with the [setup](../#setup).

## Ask well

Say three things: where, what, and when to stop.

> Open staging.example.com, add any lamp to the cart and go to checkout. Stop before paying and tell me what the console says.

- **Where.** Give the address, or say “the tab I have open”.
- **What.** Name the result you want, not every click. The agent finds the buttons itself.
- **When to stop.** Say what it must not do without you: pay, send, delete, publish.

Mention “in my browser” if your agent also has other ways to open web pages.

## Things to try

### Find a bug

> The Pay button on localhost:3000/checkout does nothing. Click it in my browser, read the console and find the line that breaks.

The agent sees the page and its console, and it already has your code. Switch the extension on before you load the page, so early messages are caught too.

### Check your own change

> I changed the sign-up form. Try it in my browser with an empty email, a wrong email and a good one, and tell me which messages appear.

### Look something up where you are logged in

> Open my orders page and list everything that has not shipped, with its date.

It uses the login you already have, so you never give it a password.

### Collect a list

> Go through the first five pages of results and make a table of name, price and link.

Ask for the table, not for the pages. The agent can run the whole round in one go and bring back only the answer.

### Send a file

> Attach report.pdf to the chat I have open, but let me press send.

### Do it again next week

> Save what you just did as weekly-orders.

Later, say “run weekly-orders”. See [saved flows](../docs/#save-a-flow-and-run-it-again).

## Stay in control

- **Switch it off when you are done.** With the switch off, every browser command fails at once, and the agent cannot turn it back on.
- **Watch it work.** The [activity log](../docs/#see-what-the-agent-did) shows each command as it happens.
- **Keep it out of private sites.** [Block them](../docs/#block-sites-and-hide-more-secrets), your bank first.
- **Keep passwords out of the chat.** Log in yourself, then hand over the tab.
- **Do not trust the page.** A website can contain text written to trick an agent. If yours suddenly wants to do something you did not ask for, stop it.

## When it stops

- **A captcha or a login page.** Solve it yourself, then say “go on”.
- **You switched tabs.** A flow stops when you leave its tab. Go back, or turn on **Also act in background tabs**.
- **It clicked and nothing happened.** Say “use a trusted click”. Some sites ignore anything else.
- **It is not sure an action went through.** Let it look at the page before it repeats an order or a message.

For error codes, see [Fix a problem](../docs/#fix-a-problem).
