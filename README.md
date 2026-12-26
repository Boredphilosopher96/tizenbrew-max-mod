# HBO Max mod for TizenBrew

Opens HBO Max's own TV app (`https://tizen.play.max.com/`) inside TizenBrew and adds ad skipping, playback speed,
intro/recap skipping and a diagnostics panel. You sign in to HBO Max as usual, with your own subscription.

## Controls

| Button | What it does |
| --- | --- |
| **Channel Up** (or Green) | Open or close the menu |
| **Channel Down** (or Blue) | Show or hide diagnostics |
| Arrows, OK, Back | Work the menu while it is open. Back returns, then closes; it does not leave the app |

When the menu is closed, every other button goes to HBO Max. Some TVs hide Samsung's own functions from pages opened by
TizenBrew, and HBO Max then ignores Back, Play, Pause, Rewind and Fast-forward. The mod gives the app its normal TV key map
back, and "Yes" on the exit dialog returns to TizenBrew.

## Features

- **Ads**: skips ad breaks in movies and episodes. If a break cannot be skipped, it is muted and played at 2x while the app
  itself reports an ad, then sound and speed are restored. Live channels are only muted. Can hide ads on the pause screen.
- **Skip method**: *Jump* goes straight past a break. *Fast-forward muted* plays it muted at 2x and never jumps, for TVs whose
  sound decoder fails when playback jumps from an ad to the programme. After two such errors the mod changes to it by itself.
- **Speed**: 0.5x to 2x, with a choice of step. Not used on live streams or videos under 3 minutes.
- **Skip intro, recap, promo, credits**: automatic, or leave it to the app's own Skip button.
- **Screen**: clock, dimming while paused, playback stats.
- **Diagnostics**: opens by itself if the app has not started after 20 seconds. Take a photo of it when reporting a problem.

## How it works

The module recognises the app's player classes by their method names as their code loads, and uses the player's own ad
timeline and seek functions. It does not look at page text or styling. If HBO Max changes those classes, the module leaves
playback alone and the menu says it is not connected. It does not touch DRM, sign-in or subscription checks.

## Status

Tested signed in on one TV, a 2025 Samsung with Tizen 10: opening ads and one mid-film break were skipped on one film, with picture
and sound fine. Speed, the menu, Pause, Rewind, Fast-forward and Back worked
when the module was loaded early. In 1.0.2 Back stopped working when TizenBrew loaded the module late; 1.0.3 fixes that, tested
on a computer with HBO Max's own key handling, not yet on a TV. Skipping intros has not been tested on a TV.

TizenBrew supports Tizen 3.0 (2017) and newer. The module avoids anything those older browsers cannot read and checks for TV
features before using them, but it has not been tried on any other version. HBO Max's app may itself not run on older TVs.

Not affiliated with HBO Max, Warner Bros. Discovery or Samsung. MIT license.
