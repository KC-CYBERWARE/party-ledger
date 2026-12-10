# Party Ledger

A live D&D 5e tracker for your whole table, in the browser. Everyone joins with a campaign code, makes their own character, and sees changes from everyone else right away.

## What it tracks

- **Characters**: ability scores and modifiers, saving throws, all 18 skills (proficiency and expertise), passive scores, AC, initiative, speed, HP and temp HP, hit dice, death saves, exhaustion, conditions, concentration, attacks, spell slots (including Pact Magic), spell list, class resources (Rage, Ki and so on), inventory with weight and attunement, coins, features, proficiencies, personality, backstory and notes. Short and long rest buttons reset the right things.
- **Party**: everyone's HP, AC, passive Perception and conditions at a glance, plus the party treasury and shared notes.
- **Combat**: an initiative tracker with rounds and turns. Add the whole party with one click (it rolls their initiative) and add groups of monsters. Players see monster health only as Unhurt, Hurt, Bloodied or Down.
- **Story**: session journal, quests, NPCs, places, party loot and a timeline, each with search.
- **Dice**: every roll happens on the server, so it's fair. It understands rolls like `2d6+3`, `4d6kh3` and `d%`. Click any skill, save, attack or spell to roll it. There are advantage and disadvantage buttons, and a chat box.
- **DM tools**: the DM password unlocks the DM Screen (private notes and session prep). The DM can hide any story card, monster or roll from players and reveal it later.

Each player can only change their own character. The DM can change anything.

## Put it on Render (free)

1. Go to https://render.com and sign in with GitHub.
2. Click **New +**, then **Web Service**, and pick this repository.
3. Use these settings:
   - Runtime: **Node**
   - Build Command: `npm install`
   - Start Command: `npm start`
   - Instance Type: **Free**
4. Click **Create Web Service** and wait for "Your service is live".
5. Open the `.onrender.com` link, click **Start a new one**, and share the campaign code (or the 📋 invite link) with your players.

On the free plan, the server goes to sleep after about 15 minutes with nobody on. The first visit after that can take up to a minute to load.

### About saving on the free plan

Render's free servers forget their files when they go to sleep. Party Ledger handles this: every browser that opens a campaign keeps a copy of it. When someone opens the campaign again after the server forgot it, their browser puts it back. If the DM opens it, the DM-only secrets come back too.

Two extra safety steps:
- Click **💾 Backup** at the end of each session. The DM's backup includes everything. **📂 Restore** loads a backup.
- If you pay for Render, you can add a Disk, then set the environment variable `DATA_DIR` to the disk's path, and the server will keep its files for good.

## Run it on your own computer

```
npm install
npm start
```

Then open http://localhost:3000.
