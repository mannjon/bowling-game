# Bowling

Swipe-to-throw bowling game. Move your finger along the screen to throw —
swipe direction and speed set the line and power. Twirl your finger first,
Pokémon Go curveball style, and the ball curves during the roll in the
direction of the twirl.

- 1 player, or 2 player local pass-and-play with both scores shown
- Customize your ball's color and pattern before playing (each player
  gets their own in 2 player)
- Standard 10-frame scoring: strikes, spares, proper pin resets
- No accounts, no database, no login

## Stack

Next.js 15 (App Router) + React 19 + TypeScript + Tailwind CSS 3.
The game is canvas-rendered (`src/components/BowlingGame.tsx`); scoring
logic lives in `src/lib/scoring.ts`.

## Run locally

```bash
npm install
npm run dev   # http://localhost:3000
```

## Deploy

Import this repo into Vercel (framework auto-detects Next.js, no
environment variables needed) and deploy.
