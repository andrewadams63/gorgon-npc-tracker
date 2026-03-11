# Gorgon NPC Tracker

A local web app for tracking Project Gorgon NPC vendor wallets — their weekly spending caps, how much gold is remaining, and when they reset.

## How it works

Project Gorgon NPCs have a weekly spending cap that scales with your favour level with them. The timer starts the moment you sell your first item in a cycle. This tool reads your `Player.log` file and tracks each NPC's wallet state across sessions, persisting data so nothing is lost when the game restarts.

## Requirements

- [Node.js](https://nodejs.org) (LTS version recommended)

## Setup

### 1. Configure your log path

Open `config.json` and set `logPath` to point at your Player.log file. Replace `YOUR_USERNAME` with your Windows username:

```json
{
  "logPath": "C:\\Users\\YOUR_USERNAME\\AppData\\LocalLow\\Elder Game\\Project Gorgon\\Player.log",
  "port": 3000
}
```

Your Windows username is the name of your user folder — you can find it by opening File Explorer and navigating to `C:\Users\`.

### 2. Start the tracker

Double-click **`start.bat`**.

- First run: automatically installs dependencies, then launches
- Opens your browser to `http://localhost:3000`
- Leave the terminal window open while you play

To stop it, close the terminal window or press `Ctrl+C`.

## Features

- **NPC cards** showing name, favour level, remaining gold, progress bar, and reset countdown
- **Persists across sessions** — data is saved to `data.json` so NPCs you visited in previous sessions are remembered even after the game restarts the log
- **Wallet refill detection** — if a reset timer has passed since your last visit, the card is updated to show the wallet has refilled
- **Live countdown** to each NPC's reset time
- **Last visited** timestamp on every card
- **Filters** by favour level and status (timer running / ready / unlimited)
- **Sort** by reset soonest, most cash remaining, most spent, name, favour level, or last visited
- **Search** by NPC name
- **Auto-refreshes** every 60 seconds; manual Reload button re-parses the log immediately
- **Remove** any NPC from tracking with the × button on their card

## Card colour guide

| Colour | Meaning |
|--------|---------|
| Green  | >50% wallet remaining |
| Yellow | 20–50% remaining |
| Red    | <20% remaining |
| Green (refilled banner) | Reset fired since last visit — wallet is full again |
| Blue   | Unlimited purchasing cap |
| Grey   | Not yet interacted with (no data) |

## Favour levels

NPCs have the following favour tiers (lowest to highest):
Neutral → Friends → Close Friends → Like Family → Soul Mates

Higher favour generally means a larger spending cap.

## Files

| File | Purpose |
|------|---------|
| `config.json` | Log file path and port — **edit this first** |
| `data.json` | Auto-generated persistent NPC state — do not edit manually |
| `server.js` | Backend: log parser and API server |
| `public/` | Frontend: dashboard UI |
| `start.bat` | Windows launcher — double-click to run |

## Updating

When a new version is available, copy over the new files (everything except `config.json` and `data.json`, which hold your settings and tracked state).
