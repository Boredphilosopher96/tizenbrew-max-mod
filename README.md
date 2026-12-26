# HBO Max mod for TizenBrew

Opens HBO Max's own TV app (`https://tizen.play.max.com/`) inside TizenBrew and adds ad skipping, playback speed,
intro/recap skipping and a diagnostics panel. You sign in to HBO Max as usual, with your own subscription.

## Controls

| Button | What it does |
| --- | --- |
| **Channel Up** (or Green) | Open or close the menu |
| **Channel Down** (or Blue) | Show or hide diagnostics |
| Arrows, OK, Back | Work the menu while it is open. Back returns, then closes; it does not leave the app |

When the menu is closed, every other button goes to HBO Max unchanged.

## Features

- **Ads**: skips ad breaks in movies and episodes. If a break cannot be skipped, it is muted and played at 2x while the app
  itself reports an ad, then sound and speed are restored. Live channels are only muted. Can hide ads on the pause screen.
- **Speed**: 0.5x to 2x, with a choice of step. Not used on live streams or videos under 3 minutes.
- **Skip intro, recap, promo, credits**: automatic, or leave it to the app's own Skip button.
- **Screen**: clock, dimming while paused, playback stats.
- **Diagnostics**: opens by itself if the app has not started after 20 seconds. Take a photo of it when reporting a problem.

## How it works

The module recognises the app's player classes by their method names as their code loads, and uses the player's own ad
timeline and seek functions. It does not look at page text or styling. If HBO Max changes those classes, the module leaves
playback alone and the menu says it is not connected. It does not touch DRM, sign-in or subscription checks.

## Status

Tested in desktop Chrome with the real app up to its first screen, and with the app's real player code playing a local file.
Signed-in, DRM-protected playback on a TV has not been tested.

MIT license.
