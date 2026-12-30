# Exile Ledger

A price checker for Path of Exile 2 that runs on your own PC. Hover over an item in game, press **Ctrl+C**, and its price appears on a live page, next to everything else you've checked and what it's all worth.

Load the build you're following and it also points out items that suit it. Tell it what you're wearing and it says whether a find is an upgrade, what to look for next, and when crafting is worth the currency. On Linux it can add all that to your loot filter.

![Exile Ledger recommending a pair of boots, with the next upgrades to look for below and an exile standing in a torchlit hall](docs/screenshot.png)

This product isn't affiliated with or endorsed by Grinding Gear Games in any way.

## Install

Set the game's language to English first. Other languages don't work yet.

### Windows 10 or 11

1. On the [Releases page](../../releases/latest), download the file ending in `windows-x64.zip`.
2. Right-click it, choose **Extract All**, and open the new folder.
3. Double-click **Install**. It asks whether you want a desktop icon.
4. Exile Ledger starts and opens its page in your browser. Later, start it from the Start menu or the desktop icon.

Windows may say it "protected your PC", because the installer isn't signed by a registered company. If you downloaded it from this page, choose **More info**, then **Run anyway**. The scripts are plain text if you'd like to read them first.

You don't need administrator rights or anything else installed.

### Linux

1. On the [Releases page](../../releases/latest), download the file ending in `linux-x64.tar.gz`.
2. In a terminal, in the folder you downloaded it to:

       tar -xzf ExileLedger-*-linux-x64.tar.gz
       ./exile-ledger/install.sh

3. Start it from your app menu, or run `exile-ledger`.

You need Path of Exile 2 on Steam, and an X11 desktop or Wayland with XWayland (the usual setup). It also uses your distribution's Xlib package for Python. If that's missing, the installer tells you the command for it.

## Use it

1. Start Exile Ledger and leave its small window open. Closing that window stops it.
2. In game, hover over an item and press **Ctrl+C**.
3. Look at the page, for example on a second monitor.

- **The page is closed, or says it's disconnected:** start Exile Ledger again. If it's already running, this only opens the page.
- **An item doesn't appear:** click the page and press Ctrl+V. Close other price checkers and clipboard managers while you use it.
- **You hold several stacks:** type the full amount in the Qty box. It stays until you remove the item.
- **The same item twice:** copying it again updates it instead of adding it twice.

## Your build

Choose your build's `.build` file, or the zip from a Mobalytics guide, in the "Your build" panel. You can also drop it anywhere on the page. Items that suit the build are then marked, with the reason:

- uniques the build names
- skill and support gems it uses
- gear with at least two of the mods it wants in that slot, each at half the build's roll or better
- gear with the same base type

Guides often have several stages, such as one per act. Pick one under "Match against", or leave it on every stage. Passive skills aren't used.

## Your gear and upgrades

Made with melee characters in armour or evasion in mind. Bows and crossbows are compared by their damage, but spells, minions and energy shield builds won't get useful advice yet.

1. Click **Enter your stats** and copy the numbers from your character sheet. On Linux, add your character's name and your level then updates by itself.
2. In game, press **Ctrl+C** over each piece you're wearing, then click **Wearing it** on the page.

From then on, every item you copy is compared with what you wear in that slot. Each slot also shows what to look for next: rolls that can drop at your level and would beat what you have. When you click **Wearing it** on an upgrade, that becomes the new piece to beat. **Undo** reverses the last swap.

For an item that isn't an upgrade yet, the page also says whether it's worth spending currency on: the orbs to use, what they cost today, and the rough odds of beating what you wear. It does the same for the piece you have on. The game doesn't publish its mod chances, so the odds assume every kind of mod is equally likely and better rolls are rarer.

Flasks are judged on how much they restore, how fast and how often. Charms aren't scored: the page shows which ones your build uses, and your belt decides how many fit.

Scores balance life, missing resistances and damage. They're a rough guide: special effects on uniques aren't scored.

## Loot filter

Linux only for now. Nothing is written until you click **Make my loot filter**. You need an online filter chosen in the game's options first, such as NeverSink's.

The app then writes `ExileLedger.filter` next to your game settings. It's a copy of the online filter you had chosen, with a few looks added: your weakest slots, other gear for your build, currency and gems worth at least the price you set, and anything worth a divine or more. Unidentified uniques don't say which one they are, so only bases that could be worth a divine stand out. Choose it in the game's options. The page tells you when it's worth reloading. Your original filter isn't changed, but the copy doesn't pick up its later updates while ExileLedger is selected.

## Which currency

By default each price is shown in the currency most buyers pay for that item with, and the last item panel shows the full split. "Prices in" switches everything to exalted, chaos or divine. Uniques have no payment data, so they show exalted, or divine once they're worth at least one.

## Where prices come from

| Item | Source | Meaning |
|---|---|---|
| Currency, uncut gems, runes, omens and so on | GGG's public Currency Exchange feed | Average of completed trades, weighted by volume, from the last 3 hours (up to 24 if trades are scarce). GGG publishes each hour after it ends. |
| Uniques | poe.ninja | Average asking price by name, for any rolls. When that could mislead (the rolls vary a lot, the price jumped this week, or there are few listings), the app checks the official trade site for copies like yours when you copy it. |
| Rares | Official trade site | When you copy one, the app searches for items with the mods that set its price, at their tiers, and reads the cheapest listings: "Not worth listing" under 5 exalted, "Worth listing" from 5, "Divine-tier find" from a divine, with a range, a confidence and the search it used. |
| Magic items, bases | Official trade site | A link with your item's base and mods filled in. "Base" widens it to every item of that kind. The search runs only when you open it. |

`~` marks a price based on very few sales or listings.

## Security

- The page is served on 127.0.0.1 only, so other devices can't reach it.
- Other websites can't use it. Programs need a secret kept in your data folder, so only programs running as your own user could get it.
- Browsers share cookies between everything on 127.0.0.1, so another local web app you open could receive this page's login. It would only give access to your ledger, and it changes every time Exile Ledger starts.
- The server runs under Deno's permission system. It can read its own folder, write its data folder, and reach `web.poecdn.com`, `poe.ninja` and `www.pathofexile.com`. On Linux it can also use the few game files below. It can't start programs or read your other files.
- On Linux it reads the game's log, for your level and area. The log also contains chat: every other line is dropped as it is read, and nothing from it is kept.
- If you ask for a loot filter, it also reads the filter you chose and the game's settings file, which names it. It uses nothing else from that file. The only file it writes there is `ExileLedger.filter`.
- It never asks for a Path of Exile login, cookie or session ID.
- The copy helper (`windows/helper.ts` or `helper/copy_helper.py`) does the one job the server can't: reading the clipboard. It isn't sandboxed. It reads the clipboard once when the clipboard changes while the game is focused, and drops anything that isn't an item. It never presses keys or touches the game.
- The downloads are built and tested by GitHub from the code on this page, and contain the official [Deno](https://deno.com) program that runs it. The only other thing it uses is `python3-xlib`, on Linux. `SHA256SUMS.txt` on the Releases page lists what each download should hash to.

## What leaves your computer

- The app asks `web.poecdn.com` for hourly currency trades and `poe.ninja` for unique prices. poe.ninja sees the league and the type of unique, not your item. With a loot filter, every type is loaded, not only those you've copied.
- Your browser loads item pictures from `web.poecdn.com`.
- When you copy a rare you won't use (or one that looks valuable), or a unique whose poe.ninja price could mislead, the app searches pathofexile.com's trade site for items like it, to tell you what it could sell for: at most 3 searches and 2 fetches per copy, never on a timer, and it stops short of the site's rate limits. It sends the search and the app's name, with no login or cookie. This uses the trade site the way Exiled Exchange 2 and Sidekick do, which GGG's terms don't officially allow. Each check is logged in `price-checks.jsonl` in the data folder.
- The shopping list page (`/shop`) shows live offers for items listed in `picks.json` in the data folder, a file you write yourself; without it the page is empty. It searches the trade site only when you open or return to the page (if the last prices are over 5 minutes old) or press its button, never on a timer, and shares the same rate limits. The last prices are kept in `shop-cache.json`.
- Opening a trade link sends that item's details to pathofexile.com.

These sites see your IP address, as with any website. Your ledger, build and gear are never uploaded, and there is no tracking.

## Updating and removing

**Update:** stop Exile Ledger, download the new version and install it again. Your ledger and build are kept.

**Remove on Windows:** Settings > Apps > Installed apps > Exile Ledger > Uninstall.

**Remove on Linux:** `~/.local/lib/exile-ledger/linux/install.sh --uninstall`. If you made a loot filter, choose another in the game and delete `ExileLedger.filter`.

Your ledger, build, gear, character name, saved prices and a secret key are in `%LOCALAPPDATA%\ExileLedger` on Windows and `~/.local/share/exile-ledger` on Linux. Don't share that folder.

## Limits

- Prices are a guide. Very new leagues have few trades and listings, so some items show no price.
- A rare's price is an estimate from asking prices, as no one publishes what rares sold for. It's a quick-sale price: near the cheapest close listings, never above the cheapest one at least as good as yours. With few comparable listings it says "Low" confidence: check those by hand.
- poe.ninja asks apps given to many people to fetch its data through one shared server instead of from each person's PC. This app doesn't do that yet. While it runs, it loads each category of unique at most once an hour.

## Development

To run it from source, install [Deno](https://deno.com) 2, then run `./exile-ledger` on Linux. On Windows, put `deno.exe` in a folder named `runtime` here and run `windows\exile-ledger.cmd`.

    deno test --allow-read=. tests/
    scripts/package.sh      # build the downloads into dist/
    art/build.sh            # redraw the pictures; needs g++, python3 and ImageMagick
    deno run --allow-net=repoe-fork.github.io,raw.githubusercontent.com --allow-write=data scripts/build-data.ts
    deno run --allow-net=repoe-fork.github.io --allow-write=data scripts/build-gear.ts
    deno run --allow-net=repoe-fork.github.io --allow-read=data,src --allow-write=data scripts/build-pools.ts

Run the last three commands after a game patch to pick up new items and mods.

To publish a version, change `VERSION` in `src/util.ts`, then push a tag such as `v0.4.0`. GitHub tests both downloads and adds them to the Releases page.

## License

[MIT](LICENSE). Game data and other people's work are listed in [THIRD_PARTY.md](THIRD_PARTY.md).
