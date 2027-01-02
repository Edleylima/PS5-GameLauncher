// What changed in each version, for the full-screen What's New after an
// update (ui/whatsnew.js; app.js shows it once per version, after the cold
// boot, to someone who updated). Only versions with notes here get one.
// The text is English, translated like the rest of the interface (t()).

export const NOTES = {
  '2.71.0': {
    from: '2.70.0',
    sections: [
      {
        id: 'store', icon: 'bag', title: 'Steam Store, Closer to Steam',
        items: [
          ["A Bigger Showcase", "Latest has many more rows now, like the real Steam store: Featured, Top Sellers, Trending, Special Offers, Big Discounts, Most Played, New Releases, Free to Play, then Action, Adventure, RPG, Indie, Open World, Racing, Horror and Strategy, with Coming Soon last — 24 games a row. Only the first rows load when the store opens; the rest load as you go down to them, so opening the store is not a burst of requests and pictures on the processor. Collections loads the same way. Nothing loads while you play."],
          ["Deals With Categories and Filters", "The Deals tab has the filter button now, like Browse: category (genre), minimum discount (any, 25%, 50%, 75% or 90% or more), review tier and full-controller-only, with sorts for top sellers, most played, trending, newest first and name. Filters combine, Reset clears them, the count is Steam's own, and an empty result says the filters found nothing. Two honest limits: Steam's list API has no price cap and no biggest-discount or lowest-price sort, so those are not faked here."],
          ["Browse, Closer to the Official Store", "Browse gains the same filters plus release state (released, coming soon or all) and a newest-first sort, all controller-only. Prices stay in reais and descriptions in pt-BR, the adult filter still hides adult-only games without swallowing mainstream ones, and buying still opens the real Steam."],
          ["Epic Store Filters Too", "Epic Deals and Browse gain the filter panel as well: genre, a maximum price (up to R$ 20, 50, 100 or 200) and a lowest-price sort, which Epic's own search really supports. Epic's Latest and Collections gain genre rows. Epic has no discount-percent or review filter in its search, so those stay Steam-only. The free-game full page, Downloads and Wi-Fi did not change."],
          ["Wishlist With Sale Alerts", "Save a game to the wishlist from its page or from Options on its tile, in Steam and Epic together, each marked by its store, in the new Wishlist tab of each store — with today's price, the discount badge and what it cost when you added it. It is not the library Favorite, and a game you already own says In Your Library instead. When a wishlisted game goes on sale, or its discount grows, the launcher warns you with a notification and a card in the quick menu's information panel; the same sale never warns twice. Prices are checked only when Home or a store opens — never while a game runs, nothing watches in the background. Turn the alerts off in Settings › Store › Wishlist. One honest limit: the list lives in this launcher and does not change your Steam or Epic account wishlist."],
          ["More on Every Game's Page", "A game's page now says how many people are playing it on Steam right now — on the store page and on your own game's page, beside your play time, last played, achievements, size, reviews, genre, controller support and whether it has Brazilian Portuguese, with or without dubbing. It is Steam's own public count, asked once when the page opens and cached a few minutes; never polled, never while you play. Steam only publishes the current number, so there is no 24-hour peak, and Epic does not publish a player count at all, so Epic pages leave that row out instead of inventing one. When Steam has no answer, the row simply does not appear."],
          ["Downloads Remembered After a Restart", "Pause a download, turn the PC off — or lose power — and the launcher remembers: paused and queued downloads, with their progress and queue order, are listed in Downloads when it starts again, even with Steam or Epic closed, with Resume Download picking up where it stopped, never from zero. Epic's own log is now read once at start, so a paused Epic download no longer hides until you open Epic by hand. Home announces a paused download once, with its percent, and does not nag every start. Finished or cancelled downloads leave the list by themselves. If a store needs to check the files first after an abrupt shutdown, it does that itself when the download resumes. Pausing an Epic download still happens in Epic itself — Epic gives other programs no pause route."],
          ["Explore Grade: Every Card Selectable", "In Grade mode, pressing down skipped the first cards — Downloads and its neighbours could not be selected at all. Down now lands on Downloads first and walks card by card; only from the bottom row does it descend to the rest, and Up returns the same way. Every card in the grade is reachable and confirmable."],
          ["Written Bytes Beside the Downloaded Count", "Downloads shows Gravados beside the downloaded count again on Epic downloads, like Epic's own screen (for example Download concluído 4,3 / 10,3 GB, Gravados 4,6 / 10,8 GB). The downloaded number itself is unchanged."],
          ["Turn Off Any Explore Card", "Every Explore card can now be turned off on its own — including the original ones: Friends, Downloads, Storage, Recently Played, Controller and Captures join What’s New, Game News, Most Played, Year Review and This PC. Use Opções on a card › Cartões do Explorar, or Configurações › Cartões do Explorar; Mostrar todos os cartões brings them all back. Hidden cards leave both Grade and Para o lado, focus walks past them cleanly, and turning one back on restores its place."],
          ["Find Cover and Information for One Game", "A game that arrived with an abbreviated name and no cover can now be fixed on its own: Opções › Buscar capa e informações deste jogo re-matches just that game by its current name — no more downloading everything for everyone. An exact match applies at once, close matches open a picker with covers, and no match keeps your name and settings untouched. Renaming a game now offers the same search with the new name."],
          ["Profile Picture, Chosen by Seeing It", "Editing the profile no longer lists \"Color 1\" to \"Color 8\" by name alone. The profile picture opens a visual picker: Characters and Game Covers from the games in your own library (the artwork already cached on this PC — nothing downloads and no character art ships with the launcher), Classics drawn by the launcher that work offline, or a picture file of your own. Every choice shows its thumbnail with the name under it and the focused one big in a round preview; Confirm applies, Back cancels. The choice is copied into the profile folder, so it survives the game leaving, restarts and updates, and shows on Home, the welcome screen and the profile menu. A picture file whose file is gone falls back to your initial instead of a broken image."],
          ["Artwork by Resolution", "The SteamGridDB artwork picker now filters by resolution — Triangle, or the Resolution button at the top. All Resolutions, My TV (artwork exactly your screen's width, so a Full HD TV gets the 1920 file instead of the 3840 one), Full HD, 4K, every exact size in the results with its count, and minimum-width floors. It works on every tab and in the wallpaper picker, remembers your last filter, loads more pages while a filter shows too few, and an empty result names the filter instead of just saying nothing was found."],
          ["Avatar Without the White Box", "Some of the avatar's online prop animations stood inside a big white square instead of transparent over Home. The launcher now checks the live frame a moment into the performance: if the white box is there, only that performance ends, the saved figure comes back, that prop is remembered and not performed again, and the moment's own gesture plays instead. Animations that were transparent keep working exactly as before, and the saved offline figure clears transparent as always."],
          ["Wallpapers and Themes, Seen Before Choosing", "The same name-only problem was in the wallpaper screens, and it is fixed everywhere a picture is chosen: Explore Background and the new Wallpapers From My Games show thumbnails of every wallpaper with a big preview — your library games' background art, copied from the local cache, nothing downloaded — official Steam background art results show the art itself, the Design themes show each theme's preview, and picking a picture file shows thumbnails in the list with a big preview of the focused file. Confirm applies, Back cancels, Home effects do not change."],
        ],
      },
    ],
  },
  '2.70.0': {
    from: '2.69.0',
    sections: [
      {
        id: 'corrections', icon: 'sparkle', title: 'Corrections From the TV Test',
        items: [
          ["Dark Opening, Matching Screens, No Blue Spheres", "The opening was corrected from the TV test and then given more effect, as you asked after the preview video: its background is the PS5 theme's own light from the first frame — no white flash from the launcher page, no blue wash of our own — with the small notice below the middle, then the PS5 Effect itself in the opening, its animation redone for the reference video: golden flakes rising out of focus in two layers with teal bokeh, diagonal light beams from the top-left, the dust band through the centre-right and lower half, then the dust turning in a spiral and gathering into the centre until it reaches the mark, born small in its thin ring as the dust settles back to floating around it — only the two in the centre, the ring around the icon and the icon itself, both white and pulsing softly, with the effects carrying on around them — the ring expanding, then easing back, and when the button line appears above it the same white pair stays exactly as it was — same size, same place in the centre, not dropping or shrinking. Pressing PS fades to near black and the profile select comes in over the same continuous effect, contained, so the screens match each other, and Home builds in without a colour jump or flash. The blue spheres are gone completely, with nothing invented in their place. The effects you use or can pick on Home did not change at all — same drawing, same animation, same options; the opening has its own copy, running only while it and the profile show, and afterwards nothing is left running. It also runs lighter now: nothing invisible animates behind it, its blurred layers draw at a quarter of the pixels, and with hardware acceleration off it drops the heavy layers by itself instead of stuttering. The sound did not change."],
          ["Quick Menu Never Over the Opening", "Tapping PS during the opening could open the quick menu over it, especially right after restarting the launcher, before its window read as in front. Now, while the opening and profile screens are up, a PS tap belongs to them alone — it only advances the opening and never opens the menu. Holding PS stays Xbox, and after the profile and Home the quick menu works as before, over any game or app."],
          ["Colored Fireworks", "The New Year theme’s fireworks and the midnight salvo are colored now, not one colour: gold, red, green, cyan, purple, pink and white, one colour per burst with its trail in the same colour. The option is called Colored Fireworks now, in the same place, with the same controls — Theme Effect Off still turns the theme’s fireworks off, and nothing runs while you play."],
          ["Explore Cards Keep Their Size", "In Explore, focusing Game Captures squeezed the Year Review card beside it into a narrow vertical strip with its text wrapping word by word — and focusing Year Review squeezed Game Captures the same way. The card grid only had six fixed columns, and the extra card fell into an automatic seventh column that compressed to fit. Every column keeps the same fixed width now, for any card: cards keep their own size, focus only highlights, and the row scrolls and clips at the screen edge instead of squeezing a neighbour. The card order and the option to hide Year Review are unchanged, and it costs nothing while you play."],
          ["Explore Cards in a Grid", "Your idea while swapping cards in Customize Explore, corrected after the photos: not one card under another — the cards that hid off to the side, out of sight while you are on the first ones, now wrap down to the next row, side by side like a grid, so you see them all by going down instead of hunting sideways. One setting, Explore Card Direction — Sideways (the current layout, and the default, so nothing changes unless you choose) or Grid. It is in the Customize Explore menu and in Settings › Home › Explore Cards, the same setting in both places. Cards keep the same size and order, your hidden cards and the Year Review toggle are preserved, focus stays on the same card when you switch, and left/right walks the row while up/down changes rows. Going down from Home is in two stages, as you asked: the first press shows the first information, one more press down shows the rest of the grid, and up undoes it stage by stage — arrow or stick, either one. A card's own carousel (What's New, Most Played) still runs on L1 / R1 inside the card. Layout only on Home/Explore; nothing runs while you play."],
          ["Free Epic Games Get the Full Page", "You showed the difference: the free/gift Epic game page was nearly empty — just Free, Get in Epic Games, and a Screenshots row with the key art and the gift-wrap image — while a normal Epic game page came complete. Now a free game opens the same complete page: the launcher fetches the product's own page data from Epic (description in pt-BR when Epic has it, developer and publisher, date, genres, real screenshots, free price with its deadline when Epic reports one), instead of only the thin free-list data. Screenshots are real screenshots only: gift-wrap art, repeated key art and broken/black images are out, and if there is no real screenshot the row is omitted rather than calling the gift a screenshot. Descriptions are cleaned for any Epic game: no raw markup leaking, no short-plus-long duplication. Get in Epic Games still opens Epic for you to claim there; the launcher never claims or buys on your account. The fetch happens only when the page opens; nothing runs while you play, and the adult filter still does not swallow mainstream games."],
          ["Downloads Screen, Closer to Epic's", "You sent Epic's Downloads screen next to ours and asked to get closer. Now: the current download card is Epic's dark blue-grey with the art only in the left strip (no blurred colour wash), blue progress bar, \"Fazendo o download 30% 29 min 11 s\" wording, and both counts with icons — Download concluído and Gravados — whenever the store reports the written figure. Pause, cancel and … sit on the card's right, all controller-reachable. The queue is visible right under the current download, Epic-style: Na fila, each waiting game with art, title and \"Na fila · Aguardando download atual\", Baixe agora, X to remove it and … for more — the game waiting behind no longer hides below the graph. Baixe agora really swaps where a real route exists: downloads running through the launcher's own Epic sign-in jump the queue and the current one pauses with progress kept, and Steam takes its update-now route; for Epic Games Launcher downloads Epic gives no outside route, so the button says so plainly and opens Epic, where its own Baixe agora swaps without either download losing progress. The speed panel is dark with soft filled blue Baixar and pink Escrever waves, real numbers in the store's units. Storage stays below in the same dark style, and if the free space cannot hold what still has to be written (current plus queue), a plain warning says so with the real numbers. Steam downloads use the same layout, showing only what Steam reports. The graph and screen only update with Downloads open and the launcher awake; nothing new runs while you play."],
          ["Wi-Fi Shows Only Networks in Range", "The Wi-Fi list works like a phone or a normal PC now: only networks the search really detected in range, grouped when the same network appears more than once, with the real signal and security and the connected one marked. Saved Windows networks that are off or out of reach no longer appear. If Windows Location hides the nearby list, the screen says so plainly and offers Open Windows Location Settings and Search Again, controller only — no saved ghosts in their place; the network you are connected to can still show as Connected when Windows lets it be read. Connecting, disconnecting and typing the password on the on-screen keyboard work as before, and the search still runs only when you open the tab or ask again, never while you play."],
        ],
      },
    ],
  },
  '2.69.0': {
    from: '2.68.0',
    sections: [
      {
        id: 'newyear', icon: 'sparkle', title: 'New Year',
        items: [
          ["New Year Theme With Golden Fireworks", "Settings › Appearance gains the New Year theme: golden light and slow golden fireworks rising behind Home, drawn like the other theme effects and paused while you play. With the theme on and Theme Effect on Automatic, the fireworks stay instead of following the selected game; picking another effect by hand still wins, and Theme Effect Off turns the fireworks off. Golden Fireworks can also be picked by hand over any theme. The theme stays in the list all year."],
          ["Fireworks Salvo at Midnight", "At midnight from December 31 to January 1, in the PC's own time, a bigger golden fireworks salvo and Happy New Year show over Home, once per turn of the year. It only fires with the launcher open on Home at midnight: if you are playing, nothing interrupts the game and the greeting waits for your return to Home that day, then never repeats that year. Turn it off in Settings › Appearance › New Year Fireworks Salvo. Nothing watches the clock while a game runs."],
          ["Year Review in Explore", "Explore gains the Year Review card: hours played, your most played game, achievements unlocked and how many games entered the library, worked out only when you open the card, from data the launcher already keeps — nothing in the background. One honest limit: the launcher kept total hours, not hours per year, so this first review shows the recorded total and says so; from this turn of the year it keeps a mark, and next year's review shows that year's own hours and achievements. The achievements total counts what was read on this PC, and a game with no entry date is not counted as entering this year. Hide the card in Settings › Home › Explore Cards › Year Review Card."],
          ["Opening Like the Video", "The start-up opening was redone to match the reference video: black fading in, the small health notice, sparse white and golden dust over a navy gradient with light from the top left, then the launcher’s own mark small and white inside a thin luminous ring at the centre, with “Press the PS button on your controller.” small at the top — only that button goes on, and it never opens the quick menu. Pressing it fades to near black and big royal-blue orbs drift toward the camera into the profile select. The start-up chime lands with the mark: the console’s own when this PC has it in ps5assets, otherwise a built-in synthesized reserve in the same spirit, never a downloaded sound; the onboarding music follows it. It is drawn from scratch in code, with the same mark as before; the notice is shortened and points to no settings page, because there is none to point to. Turn the opening off in Settings › System › Startup › Startup Screen. It runs only while it shows; afterwards nothing is left running."],
          ["Countdown in the Quick Menu", "On December 31, the New Panel With Information quick menu shows how long is left to the turn of the year, worked out when the menu opens — no clock watcher behind a game — and the card is gone by itself after midnight. Confirming it opens Settings › Appearance, where the New Year theme lives."],
        ],
      },
    ],
  },
  '2.68.0': {
    from: '2.67.0',
    sections: [
      {
        id: 'quickmenu', icon: 'guide', title: 'Quick Menu',
        items: [
          ["Back to the Game Without Xbox", "Going back to a running game from the launcher could fail with the window notice, while switching through Xbox worked. The launcher could give up before stepping aside, count a focus call that returned false as failure even when the game was already in front, stop checking too soon while the game was still restoring, and not recognize the game's own child process window as the game. Now it steps aside first and asks again, success is the game really being in front with focus, the check waits while the game restores, and windows running from the game's own folders count as the game — any game or app. If it still fails, the launcher comes back and the notice names the controller-only way out: hold PS and switch through Xbox, or try Continue again. Holding PS stays Xbox, and nothing runs behind the game."],
          ["Wi-Fi Search Finds It Again", "Disconnecting from Wi-Fi worked, but searching again could find nothing, and reconnecting meant going through Xbox mode. One search right after disconnecting could come back empty while the adapter was still settling, and the launcher gave up. Now the search tries again on its own, and when the nearby list still cannot be shown, the networks saved in Windows are listed so you can reconnect to yours with the controller alone, without typing the password again. The warning still names the real cause when Windows hides the nearby list. It searches only when you open the tab or ask to search again, never while you play."],
          ["MSI Information Turns Off in Every Game", "Turning MSI Information off could leave it drawn on screen in a game whose drawing process is a child of the one the launcher follows — off in the option, still on the game — while another game turned on and off fine. The choice was being saved to the wrong RTSS profile, and the panel said RTSS had not hooked into the game even with the information drawn, because its reading of RTSS came back empty. Now on and off are written to every RTSS profile that belongs to the game, the FPS limit with them, and the panel reads the game's real entry: hooked, current FPS, and which switch is closed, in plain words. Nothing new runs behind the game."],
          ["Menu Clean Over the Starting Screen", "Opening the quick menu while a game was still on its Starting screen could leave the game's big logo drawn over the menu, crossing the game panel. The Starting screen sat in a layer above the menu inside the launcher page. While the menu is open it now steps below it, so the menu shows clean; closing the menu brings the Starting screen back as it was, and the game keeps starting behind it."],
        ],
      },
    ],
  },
  '2.67.0': {
    from: '2.66.0',
    sections: [
      {
        id: 'quickmenu', icon: 'guide', title: 'Quick Menu',
        items: [
          ["MSI Information That Really Shows", "Turning MSI Information on in the game panel could show it on and still put nothing on screen — in any game. There are two switches in series: this game's RTSS profile, and RTSS's general switch, the one the Afterburner hotkey flips. The menu only touched the first. Now turning it on opens both and checks they really opened, for 64-bit and 32-bit games alike; turning it off closes only this game's, never the others. The panel also says plainly which switch is closed — profile off, general switch off, RTSS not hooked into the game yet, Afterburner closed — instead of showing on over an empty screen, and the current FPS is read from the game's own RTSS entry. If Windows keeps the RTSS profile folder locked so nothing saves, Unlock the RTSS Profiles Folder appears in the panel and in Settings › Games › Performance: once, with your confirmation and the controller, reversible there. Nothing new runs behind the game."],
          ["Home Answers the Controller Again", "Leaving a game through the quick menu to the launcher screen, with the game still open behind, could land on a home screen that did not answer the controller until a mouse click — in any game or app. The launcher claimed its focus while the menu window was still in front covering it, and nobody claimed it again once the menu hid, so Windows handed the foreground elsewhere. Now, when the menu leaves for the launcher, the launcher claims its focus after the menu is gone, verified, page included, so Home navigates with the controller straight away. Switching away through Xbox during that moment is still never fought, holding PS stays Xbox, and going back to the game is unchanged."],
          ["Running Apps Expands Only on Confirm", "Passing the focus over Running Apps in the quick menu no longer expands the tab by itself — it only highlights, like the other items, and Confirm expands it. Back collapses it without closing the menu, and opening an app from inside the tab works as before."],
          ["Wi-Fi Shows the Connected Network", "The Wi-Fi tab could show only the Location warning and hide even the network you are connected to, while Xbox mode showed it connected. One denied Windows query used to abort the whole search and throw the connected network away. Now each query is tried on its own, the connected network is read the way Windows allows without Location — name, signal and security on screen — and only the nearby list stays behind the Location switch, with the warning naming the exact switch that is off. Turn it on, come back and Search Again lists the networks around you."],
        ],
      },
    ],
  },
  '2.66.0': {
    from: '2.65.0',
    sections: [
      {
        id: 'quickmenu', icon: 'guide', title: 'Quick Menu',
        items: [
          ["Quick Menu Stays Over the Game", "Opening the quick menu inside a game could throw you onto the launcher home screen, and then the menu closed by itself — out of the game without Home ever being pressed, in any game or app, fullscreen or borderless. The menu guard treated the launcher window in front as you switching to it through Xbox, with none of the opening grace every other window already had: while the menu was still claiming focus, Windows could hand the foreground to the launcher behind for an instant, and that was enough to close the menu. The launcher window now gets the same grace — during the opening and the first moments after the menu answers, the guard claims the menu focus back instead of closing. Only once the menu has settled does switching to the launcher through Xbox close it quietly, as before. Holding PS stays Xbox, closing returns control to the game or app, and nothing runs behind the game."],
          ["Quick Menu Checked End to End", "The whole quick menu code was checked before this update, and the other routes that could close it by itself, throw you Home or leave a dead controller are fixed too. A game ending in the background no longer closes a menu that is over another app or drags you Home. Closing the menu never yanks focus away from an app you switched to through Xbox. YouTube, YouTube Music and Browser opened from the menu inside a game no longer close themselves a moment after opening. Customizing one menu style no longer leaks its order and hidden items into styles you never customized. If muting the virtual controller or resuming the frozen game fails once, it is retried instead of being remembered as done. Holding Enter, Esc or Options on a keyboard no longer walks through the menu. Nothing new runs behind the game."],
        ],
      },
    ],
  },
  '2.65.0': {
    from: '2.64.0',
    sections: [
      {
        id: 'quickmenu', icon: 'guide', title: 'Quick Menu',
        items: [
          ["Back to the Game, With Focus", "Returning to PUBG had two faces: in borderless window it would not come back at all and the notice said the window could not be switched to; in fullscreen it came back on screen but focus stayed stuck until a click or opening the menu twice. The launcher stayed full-screen in front for every try and only minimized afterwards. Now it hands its foreground rights to the game, steps aside first when the plain tries fail, checks the game really is in front, and activates its window properly — the click's road, without the click. If the return still fails, the launcher comes back and says so instead of leaving a black screen. Holding PS stays Xbox, and nothing runs behind the game."],
          ["Wi-Fi Name Read Properly", "The connected network could show a garbled name, a made-up signal and unknown security: the launcher asked Windows the wrong question and read the short answer as the connection. It asks the right one now, so the name, signal and security are the real ones, and a name that truly cannot be read is said plainly instead of shown as garbage. When Windows still blocks the search for Location permission, the Wi-Fi tab gains Open Windows Location Settings, straight to the right Windows page with the controller; turn Location on, allow desktop apps, come back and search again."],
          ["MSI Information On or Off", "The running game's Quick Menu panel gains MSI Information: turn the MSI Afterburner overlay — FPS, temperatures and usage — on or off on that game screen alone, without leaving the game, remembered per game. It uses RivaTuner Statistics Server, which comes with MSI Afterburner and already draws that overlay, so nothing new runs in the background while you play and the FPS limit keeps working either way. If MSI Afterburner is closed, the panel says so plainly: without it there are no temperatures to show. Turn the option off in Settings \u203a Games \u203a Performance \u203a MSI Information on the Game Screen."],
        ],
      },
    ],
  },
  '2.64.0': {
    from: '2.63.0',
    sections: [
      {
        id: 'quickmenu', icon: 'guide', title: 'Quick Menu',
        items: [
          ["Quick Menu Opens Inside Epic Again", "Tapping PS inside Epic could open nothing at all. Epic is several processes, and when its window changed process the menu guard read that as the Xbox switcher and closed the menu before it even drew. The guard now knows the family of an app — Epic and its helper, Steam and its helper, the same folder — and gives the menu its first moments before judging. A stuck menu also frees itself, so the next PS tap opens fresh. Holding PS stays Xbox, closing returns control to the app or game, and nothing runs behind a game."],
          ["Back to Epic Without the Black Screen", "Going back to Epic from the quick menu could land on a black screen, with only the Xbox window to escape. The launcher stepped aside before checking Epic had really come to the front. Now it checks first, steps aside, and checks again: if Epic is not really in front, the launcher comes back and says so instead of leaving a black screen. The same check covers games and apps."],
          ["Wi-Fi Is Back, and It Finds Networks", "Wi-Fi returns to the quick menu and to Settings › System › Wi-Fi: see networks, signal and security, connect and disconnect, controller only. The old Wi-Fi found no networks at all, so this one searches the way Windows itself does and waits for the search to finish before listing. If the list ever comes back empty, it names the reason — Windows Location permission off, the WLAN service stopped, radio off, no adapter, or really no network in reach — never a bare empty list. It searches only when you open the tab, never while you play. A password is typed on the on-screen keyboard and only Windows keeps it, like any saved network."],
          ["Customize Follows the Style", "Customize used to show the Classic screen even in the New Panel styles, and one order and hidden list served all three styles. Now each style — Classic, New Panel and New Panel With Information — has its own Customize screen in its own look, with its real items, and its own order and hidden shortcuts: hiding Controllers in the Panel no longer hides it in Classic. A style you have not customized yet starts from your current setup, so nothing you already arranged is lost."],
        ],
      },
      {
        id: 'downloads', icon: 'fSystem', title: 'Downloads',
        items: [
          ["Download Sizes Match the Store", "The same LEGO Star Wars download read 12.4/37.0 GB on Epic's screen and 13.5/39.7 GB here. The bytes were right; the unit was wrong — Epic, like Steam, counts binary GB, and the launcher was formatting Epic in decimal GB, inflating downloaded and total by the same 7%. Both stores now show in the store's own unit everywhere: Downloads screen, quick menu, Explore card, game page and the start notification."],
        ],
      },
    ],
  },
  '2.63.0': {
    from: '2.62.0',
    sections: [
      {
        id: 'consolesystem', icon: 'fSystem', title: 'Console System',
        items: [
          ["Console System, Controller Only", "Settings \u203a System \u203a Console System no longer asks for a keyboard: the blue window that asked you to type S and press Enter is gone. You confirm in the launcher, with the controller, and that is the only confirmation — turning console mode on, going back to normal Windows, creating a restore point and undoing everything now run hidden, with nothing to type or click, while the tab shows the progress and then the result in Portuguese: it worked, it failed and why, and the next step. If the restore point cannot be created, the tab itself asks, with the controller, whether to continue anyway or stop. The only window that can still appear is the Windows administrator permission, confirmable with the controller — and where that prompt is turned off, nothing appears at all."],
        ],
      },
      {
        id: 'quickmenu', icon: 'guide', title: 'Quick Menu',
        items: [
          ["Block Controller No Longer Blocks the Menu", "With Block Controller in Games While Menus Are Open on, the quick menu could open over an app like Hydra or Epic and not move at all — only open and close on PS. The cause: the menu page trusted the setting alone and never read the controller itself, even when the virtual controller could not start (the USB/IP driver missing, for example), while the launcher page already checked the real state. Now the menu checks it too, every time it opens: passthrough really on, the virtual controller stays quiet behind the menu so the game or app gets nothing, and the menu reads the real controller through the helper; unable to start, the menu reads the controller itself, exactly like the launcher. Either way the menu moves over any app or game. The defences stay: an app that takes the foreground back or swaps its own window gets the menu's focus claimed again, a frozen menu page is woken and, if it never answers, the menu closes by itself and hands the controller back. Holding PS stays Xbox, and closing the menu returns control to the app or game."],
          ["Connection Test With Fallback Servers", "Settings \u203a System \u203a Connection \u203a Test Connection no longer depends on a single server: if the first test server cannot be reached, it tries the next ones, upload has its own fallback, and whatever could be measured is shown with the server used. If nothing answers, the message says what failed — timeout, refused connection or server error — instead of a generic line. It still runs only when you press it."],
        ],
      },
    ],
  },
  '2.62.0': {
    from: '2.61.0',
    sections: [
      {
        id: 'consolesystem', icon: 'fSystem', title: 'Console System',
        items: [
          ["Console System in Settings", "Settings \u203a System \u203a Console System is new: the launcher stays the main screen and Windows stays hidden and lighter underneath. The step by step is inside the tab, with what changes and what does not, and the scripts ship built into the launcher for anyone who downloads it — no loose files to keep. From there you turn console mode on, go back to normal Windows right away, create a restore point, or undo everything back to exactly how it was. Every option confirms first and only acts when you press it: nothing runs in the background while you play, Steam, Epic, anti-cheat, drivers and your network are not touched, and a tap on PS stays the quick menu while holding PS stays Xbox."],
          ["Skipped Versions Show Everything", "Updating while skipping versions now shows the changes of every version you skipped, in order, each one identified — updating from V60 straight to V62 shows V61 and V62 together on this screen. Who updates version by version keeps seeing only the new one, and nothing already seen repeats."],
        ],
      },
    ],
  },
  '2.61.0': {
    from: '2.60.0',
    sections: [
      {
        id: 'quickmenu', icon: 'guide', title: 'Quick Menu',
        items: [
          ["An FPS Limit in the Quick Menu", "With a game running, its Quick Menu panel now has an FPS limit for that game alone: Off, 30, 45, 60, 90, 120, or fine adjustment one by one with left and right, and the current FPS beside it. It changes without leaving the game and is remembered per game. It uses RivaTuner Statistics Server, which comes with MSI Afterburner: RTSS holds the limit, so nothing new runs in the background while you play, and the launcher only reads the current FPS while the panel is open. If RTSS is not installed or not running, the panel says so plainly instead of pretending. Turn it off in Settings \u203a Games \u203a Performance \u203a FPS Limit in the Quick Menu."],
          ["Three Quick Menu Styles", "Settings \u203a Appearance \u203a Quick Menu Style now offers Classic, New Panel and New Panel With Information. Classic is the menu exactly as it was and stays the default. New Panel puts Home, Back to Game, Controllers, Notifications and Power in a large row, with every other shortcut grouped below with its label, the usual cards above and the same panels on the right. Customize order and hidden shortcuts are kept in every style, and the choice is remembered."],
          ["Information Centre in the Menu", "New Panel With Information adds game updates with download or resume, free games in the menu only, downloads with speed and time left, the latest and next achievement, Steam friends online, a real Steam deal and free space. It is read when the menu opens and never watched while you play. Free games only open their Epic page here; nothing is claimed for you, and they do not return to the home screen. News is labelled as a Steam deal, not your wishlist: the launcher has no stable route to your wishlist, so it never pretends otherwise."],
        ],
      },
      {
        id: 'console', icon: 'guide', title: 'Console Extras',
        items: [
          ["Steam Achievements Without Watching", "Achievements show on the game page and hub, read when you open them. Nothing watches or pops up while you play."],
          ["Play Time Statistics", "Hours, last played and launches per game, summed when a game closes."],
          ["Connection Test", "Ping, download and upload in Settings \u203a System \u203a Connection, only when you ask."],
          ["Sleep Timer", "Turn the PC off in 30 or 60 minutes from the Power menu; Windows counts down and warns."],
          ["Download Ready, After the Game", "A finished download waits and shows when you are back in the launcher, never over a game."],
          ["Profile With Level", "Your avatar and profile show a level from hours played and achievements unlocked."],
        ],
      },
    ],
  },
  '2.60.0': {
    from: '2.59.0',
    sections: [
      {
        id: 'web', icon: 'guide', title: 'YouTube, YouTube Music and Browser',
        items: [
          ["Hold Circle to Close", "Holding Circle/B now closes YouTube, YouTube Music and the Browser outright, from however deep inside you are, instead of going back page by page. A short tap still goes back one page; it waits a fraction of a second to tell a tap from a hold. The bar at the bottom of the three screens reads \"Back \u00b7 hold closes\"."],
          ["YouTube Opens Straight to Videos", "Opening YouTube landed on a redirect screen saying it would take you to youtube.com, because it opened the TV address. It now opens youtube.com directly, straight to the videos, with pointer, controls, sign-in and search as before. Only YouTube changed."],
          ["Home Leaves the Web Screens", "Inside YouTube, YouTube Music or the Browser, pressing Home in the Quick Menu did not leave: the web page sat over the home screen and stayed. Home now closes the page, destroying it so nothing stays running behind, and lands on the home screen. Friends and Messages and the sign-in screens had the same problem and were fixed the same way."],
        ],
      },
    ],
  },
  '2.59.0': {
    from: '2.58.0',
    sections: [
      {
        id: 'web', icon: 'guide', title: 'YouTube, YouTube Music and Browser',
        items: [
          ["The Pointer Stays Inside Sites", "The pointer worked on the first screen and in search, then vanished on entering a real site, and the right stick started scrolling the page like the left one. Google sites were blocking how the pointer was placed on the page, and the page was stealing the focus. Now the pointer is in place before the page loads, puts itself back if the site removes it, and stays visible inside any site in the Browser, YouTube and YouTube Music. The right stick only moves the pointer, never scrolls; scrolling stays on the left stick, D-pad and L1/R1."],
          ["Three Quick Menu Buttons Redone", "The YouTube, YouTube Music and Browser buttons in the Quick Menu were redrawn with each one's own mark — the YouTube screen, the YouTube Music disc and the Browser compass — in the same colour as the other buttons, following the menu and the theme."],
        ],
      },
      {
        id: 'downloads', icon: 'download', title: 'Downloads',
        items: [
          ["Steam Gigabytes Keep Up Without Pausing", "After the exact counters, the downloaded gigabytes fell behind Steam — 43.9 GB here against 45.3 GB there — and only jumped to the right number after pausing and resuming, because Steam only writes its counter down now and then. Now the number follows the speed Steam itself made between its last two writes, held slightly under so it does not pass Steam's, and each new write anchors it exact again. If the speed changes a lot it can sit a few tenths of a gigabyte behind or ahead until the next write corrects it. The time left now follows the slower side, downloading or writing, like Steam's."],
        ],
      },
    ],
  },
  '2.58.0': {
    from: '2.57.0',
    sections: [
      {
        id: 'web', icon: 'guide', title: 'YouTube, YouTube Music and Browser',
        items: [
          ["Web Screens, 100% Controller", "The Browser, YouTube and YouTube Music controls were redone: the pointer is big, always visible and starts in the middle of the screen instead of vanishing or appearing in a corner. The right stick moves it smoothly, Cross clicks where it points, Circle goes back and closes the screen at the first page, the left stick navigates the videos, Square plays and pauses, Triangle opens the on-screen keyboard for searching and signing in, L1 and R1 scroll the page, and L2 and R2 jump back and forward 10 seconds in a video or zoom in the Browser. A bar at the bottom of the three screens says what each button does, in Portuguese. Leaving still closes and destroys the page, so nothing stays running behind it or while you play."],
        ],
      },
      {
        id: 'removed', icon: 'check', title: 'Removed',
        items: [
          ["Wi-Fi Removed", "The Wi-Fi card and panel from the Quick Menu are gone, the whole feature removed with no dead option left in Settings."],
          ["Xbox Interface Mode Removed", "The Xbox interface mode inside the launcher is gone; only the PS5 interface remains. If Xbox mode was saved in your settings, the launcher switches to PS5 by itself, keeping your library, settings and avatar. Your Xbox account, library and Game Pass stay, and the Windows Xbox mode that starts this PC is untouched: a tap on PS still opens the Quick Menu and holding PS still belongs to Windows."],
        ],
      },
    ],
  },
  '2.57.0': {
    from: '2.56.0',
    sections: [
      {
        id: 'quickmenu', icon: 'guide', title: 'Quick Menu',
        items: [
          ["Controllers in the Quick Menu", "The Accessories card is now Controllers: it lists paired Bluetooth controllers and USB pads, connected or not, with Turn Off Controller, Restart Controller and Connect, each with confirmation first. A controller that is physically off still needs its PS button pressed to wake; Connect reaches one that is on but disconnected. Battery only shows with a real reading. The same actions are in Settings › Accessories › Bluetooth."],
          ["Wi-Fi in the Quick Menu", "A new Wi-Fi card shows the current network and the visible ones with signal strength. Connecting asks for the password on the on-screen keyboard, and disconnecting asks first. It only looks at networks while the panel is open."],
          ["YouTube and YouTube Music", "New YouTube and YouTube Music cards open the official pages full screen inside the launcher, with the right stick as pointer and the on-screen keyboard for sign-in. Sign in once and the session stays on this PC; leaving closes the page completely. If 4K stutters, pick 1080p in the player."],
          ["A Browser Inside the Launcher", "A new Browser card opens any HTTPS address or search without leaving the launcher, for sign-in pages and quick lookups, with back, reload, zoom, pointer and on-screen keyboard. Leaving closes and destroys the page; nothing stays running behind it."],
        ],
      },
      {
        id: 'downloads', icon: 'download', title: 'Downloads',
        items: [
          ["Exact Steam Gigabytes", "Steam download sizes were estimated ahead of Steam's own count and never went back, so the launcher could sit above Steam side by side — 44.5 GB here against 43.0 GB there. Now the exact downloaded and written counters Steam itself reports are shown, with no estimating ahead."],
          ["The Button While Downloading", "While a game was downloading, its button still said Resume Download and did not open the Downloads screen. Now paused says Resume Download and downloading says View Download, opening the Downloads screen directly."],
          ["Pause Downloads While Playing", "Settings › Games › Pause Downloads While Playing, off by default: turning it on pauses Steam and launcher downloads before a game opens and resumes the ones it paused when the game closes, freeing the connection and the processor for the game. Epic gives other programs no way to pause its downloads, so an Epic download keeps going."],
        ],
      },
      {
        id: 'library', icon: 'library', title: 'Library and Storage',
        items: [
          ["Installed GOG Games", "Games installed from GOG now join the library next to Steam and Epic, read from the install record on this PC — no GOG Galaxy open and no sign-in. Settings › Library › Look for GOG Games turns it off. Games you own but have not installed still need GOG itself."],
          ["Games Not Opened in Months", "Storage now has a Not Opened in 3+ Months line with how many games and how much space, opening the list already sorted by longest unopened, each marked with how long, ready to tick and uninstall there with the same protections as always. It is only worked out when the screen opens."],
          ["Stick Deadzone", "Settings › Accessories › Stick Deadzone sets how far the stick must move before the launcher reacts — small, normal or large — for navigation here. Remapping buttons inside games stays in DS4Windows, so nothing new runs while you play."],
          ["Restarting Answers the Controller Again", "After Restart Launcher, the first screen sometimes did not answer navigation until a mouse click, even though PS still opened the quick menu: the window had the focus but the page had lost it as boot handed over. The restarted copy now keeps handing the page its focus until the first screen is up, and the page asks for it back itself if it ever finds the window in front without it."],
        ],
      },
    ],
  },
  '2.56.0': {
    from: '2.55.0',
    sections: [
      {
        id: 'fixes', icon: 'check', title: 'Fixes',
        items: [
          ["Resuming an Epic Download Works Too", "Resume Download now works for Epic like it does for Steam: pressing it sends Epic's own install link for that game, which starts Epic if it's closed and carries the paused download on from where it stopped, all automatic. Cancelling an Epic download works here too, through Epic's own local service, and Epic keeps what was downloaded so it can resume later. Pausing one still opens Epic, since Epic gives other programs no way to pause its own downloads."],
          ["Resuming a Paused Install Works", "Resuming a Steam download that is still installing the game — PUBG paused at 81% — started Steam but left the download paused, then said Steam had not started the update. A game still installing is not marked installed yet, and resuming only took the right route for installed games, so it fell back to a check that does nothing for a paused install. Resuming now clears the paused mark and tells Steam to carry on for installs under way too, even with Steam closed, continuing from where it stopped. And a game with a download already under way now says Resume Download on its button — on the game page, in Options and in the store — instead of Download as if from zero."],
        ],
      },
    ],
  },
  '2.55.0': {
    from: '2.54.0',
    sections: [
      {
        id: 'fixes', icon: 'check', title: 'Fixes',
        items: [
          ["Resuming a Steam Download Works", "Pausing a Steam download here paused it in Steam, but resuming here did not: Steam restarted and the download stayed paused, then a message said Steam had not started the update. Resuming now clears Steam's paused mark, the mirror of how pausing sets it, so the download carries on from where it stopped. That message is in Portuguese now too."],
          ["Download Numbers With Less Delay", "The Downloads screen lagged a few seconds behind the stores. While a download runs it now refreshes twice a second, the speed is averaged over a shorter window, and Steam restarting to pause or resume is noticed sooner, so the numbers stay with Steam's and Epic's side by side. Nothing extra runs when nothing is downloading."],
        ],
      },
    ],
  },
  '2.54.0': {
    from: '2.53.0',
    sections: [
      {
        id: 'downloads', icon: 'download', title: 'Downloads',
        items: [
          ["Downloads Screen Like Epic's", "The Downloads screen now looks like the Epic Games Launcher's, colours and all: the game's art washed across the big card with its cover on the left, Epic's yellow progress bar, percent, downloaded and written bytes and time left, square pause and cancel buttons on the right, the blue Download and magenta Write speed waves rising and falling with the speed, the storage bars under it, and the queue below. Sizes show in each store's own units, so they match side by side: the binary GB both Epic and Steam count. Pause, resume and cancel work right there with the pad; an Epic download still opens Epic for that, since only Epic can pause its own. Written bytes and write speed only show when the store reports them."],
          ["Downloads Button on Top", "While a Steam or Epic game is downloading, a download button with its percent appears in Home\u2019s top bar, console-style; pressing it opens the Downloads screen on that game. When the download finishes, the button goes away on its own."],
          ["Download Numbers Stop Jumping", "A Steam download could jump back and forth between two counts every second. Now the number settles near the one Steam itself shows and only moves forward."],
        ],
      },
    ],
  },
  '2.53.0': {
    from: '2.52.0',
    sections: [
      {
        id: 'fixes', icon: 'check', title: 'Fixes',
        items: [
          ["Duplicate Entries No Longer Block Uninstalling", "Limbo showed twice in Storage — once as PC, once as Epic, for the same install — and each entry blocked the other: one said its folder wasn't clear, the other that it shares its program. Now the launcher knows both entries are one install: either one uninstalls it through Epic, record and folder together, both entries go, and the size counts once. The same goes for a local copy of a Steam game."],
          ["Local Games Delete Their Own Folder", "A local game like God of War Ragnarok refused to delete with \"its folder isn't clear\", even sitting in its own folder inside the games folder. Now the launcher also takes the program's own folder when it is clearly the game's, and skips a broader folder that holds a different game for the narrower own one. The confirmation shows the exact folder and its size, and warns that saves inside it go too. A program shared by different games, like an emulator, is still refused."],
          ["Epic Games With No Record Found", "HOT WHEELS UNLEASHED said no Epic install record was found and sent you to the Epic Games Launcher. The launcher now also reads the new Epic launcher's imported records and Legendary's record, whoever starts the game. When there is truly no record but the folder is clearly the game's own, only that folder is deleted — the confirmation says so, and the game stays in your Epic library."],
          ["Trailer Volume on Up and Down", "While a trailer plays — from the library or from either store — up and down on the pad now change its volume, with the level shown beside the time. Left and right move between the buttons. The level is remembered, and Settings › Library and Artwork › Game Pages › Trailer Volume sets it too."],
          ["Volume and Mute on Top in Sound", "In the quick menu's Sound screen, Volume and Mute now sit at the top of the list, before Output Device and Input Device."],
          ["Take off Home Screen, Without Hiding", "Options › Manage now has two separate choices. Take off Home Screen only removes the game from the Home Screen: it stays normal in Your Collection and does not go to Hidden. Hide Game is the old hiding, kept as it was: the game goes to the Hidden tab and leaves Your Collection until you unhide it. Pin to Home Screen brings a game back and keeps it there."],
        ],
      },
    ],
  },
  '2.52.0': {
    from: '2.51.0',
    sections: [
      {
        id: 'store', icon: 'store', title: 'Store',
        items: [
          ["The Free Game Shows Its Countdown", "The Epic free game of the day showed as Coming Soon, with no time left. Now it shows Free with the countdown ticking down like the Epic store itself — on the tile, in the big promo and at the top of the game's page — and the next mystery game counts down to when it unlocks."],
          ["Real Information on Epic Games", "An Epic game page showed a 2060 release date, Epic Dev Test Account as the developer and no description: those are placeholder data from the mystery-game offer. Now placeholders are hidden and the launcher looks up the game's real offer, so the page shows the real description, developer and release date."],
          ["Fuller Stores", "The Steam store's main screen goes from 7 rows to 11 (big discounts, Action, RPG and Indie join in) and Collections gains Open World, Co-op, Survival and Roguelike. The Epic store goes from 4 rows to 8 (free games, coming soon, more deals, more new releases and A–Z), and its Collections from 3 to 6. Rows load only when the store tab opens; nothing runs in the background."],
        ],
      },
      {
        id: 'fixes', icon: 'check', title: 'Fixes',
        items: [
          ["Epic Download Numbers, For Real This Time", "The V51 fix still showed numbers far from Epic's on the TV: Epic's own download service answers, but its operations do not always name the game the way the launcher expected, so every answer was thrown away and the old estimate showed instead. Now the operation is matched to the game by whatever it does name, and the estimate only remains if the service does not answer at all. Steam downloads keep the V51 counting, checked the same way."],
          ["Uninstall Epic Games Right Here", "Epic games can now be uninstalled from the game's Manage menu and from Settings › Storage, without opening Epic. The confirmation shows the exact folder that will be deleted for good and how much space it frees; saves and settings outside that folder stay, and the game remains in your Epic library to reinstall. If Epic is open it closes first and stays closed. When the launcher cannot prove which folder belongs to the game, it refuses and says so instead of guessing."],
        ],
      },
    ],
  },
  '2.51.0': {
    from: '2.50.0',
    sections: [
      {
        id: 'fixes', icon: 'check', title: 'Fixes',
        items: [
          ["Download Numbers That Match the Store", "An Epic download showed 0%, 95 MB of 53 GB and 78 hours left while Epic itself showed 27%, 14.6 GB downloaded and 20 minutes left. The launcher was estimating progress from one Epic process's traffic counter, and the download was not in the process it picked. Now the Epic numbers come from the Epic launcher's own download service on this PC — the same downloaded and total bytes its Downloads screen shows — with the old estimate only as a fallback. Steam downloads were checked the same way: every steam.exe process is counted, and if those counters ever crawl far under the rate Steam itself logs, Steam's own rate drives the speed and the count instead."],
          ["Speed in MB/s, Like the Stores", "Download speed now shows in MB/s, the unit Steam and Epic use on their download screens, instead of Mb/s, and the sizes in the binary GB both stores count — so the numbers here can be compared with the store's at a glance."],
        ],
      },
    ],
  },
  '2.50.0': {
    from: '2.49.0',
    sections: [
      {
        id: 'social', icon: 'friends', title: 'Friends and Messages',
        items: [
          ["The Channels You Talk In Show Up in Recents", "You wrote in a group and the conversation never appeared in Recent Conversations — only the servers were listed. That list was fed by notifications alone, and your own message raises no notification. Now a channel you open here to read and write becomes a recent, new messages in a remembered channel keep it on top (yours included), the list is kept between runs, and listing a server seeds it from your own last message in its channels. Recent rows for a server channel show the server's name and open that channel directly."],
        ],
      },
      {
        id: 'fixes', icon: 'check', title: 'Fixes',
        items: [
          ["Game News From Today, Not Just Yesterday", "The Game News card only had news from yesterday backwards: it asked just the twelve best-selling games in the region, and on a quiet day none of them had posted anything today. Now it asks thirty big games and picks the newest twelve, so news posted today shows up the same day."],
          ["Steam Really Minimizes When a Game Opens", "Steam stayed open in front of the game instead of minimizing: the launcher only tried twice in the first moments, and a slow launch could bring Steam's window back after that. Now it keeps putting Steam away over the first twenty seconds of the game opening — minimized, never closed, so the game never goes down with it."],
        ],
      },
    ],
  },
  '2.49.0': {
    from: '2.48.0',
    sections: [
      {
        id: 'fixes', icon: 'check', title: 'Fixes',
        items: [
          ["New Versions Show Up on Their Own", "The launcher now checks for a new version every 90 seconds while it is open, pausing while a game runs, so a version we just published shows up without restarting anything. It stays under GitHub's hourly limit, and if that limit is hit it quietly waits longer instead of showing an error. Configurações › Sistema › Atualização de software turns it off."],
        ],
      },
    ],
  },
  '2.48.0': {
    from: '2.47.0',
    sections: [
      {
        id: 'fixes', icon: 'check', title: 'Fixes',
        items: [
          ["Program Files Opens Now", "In Add Games, the Arquivos de Programas folder on C: refused to open: it is a Windows junction, and listing through the junction itself is denied. The file browser now walks into the real folder behind a junction, so Program Files and folders like it open normally and the program inside can be added."],
          ["AppData in the Places List", "AppData now has its own place in the file browser's list, beside Desktop and Documents, so programs that live there — Discord in AppData\\Local, for one — can be reached and added without typing a path."],
        ],
      },
    ],
  },
  '2.47.0': {
    from: '2.46.0',
    sections: [
      {
        id: 'social', icon: 'friends', title: 'Friends and Messages',
        items: [
          ["Steam Friends Fill the List, No Steam Open Behind", "With the one-time Steam key saved in Settings › Users and Accounts › Steam Friends, your friends fill the Steam tab in Friends and Messages by themselves — who is online and what they play — fetched when the screen opens, with no Steam app open behind and nothing polling. Writing still opens the Steam chat on the web inside the launcher and closes when you leave it. Without the key, the tab now has a Set Up Steam Friends row that takes you straight to that setting."],
          ["Discord Opens and Closes With the Screen", "With Discord installed on the PC, entering Friends and Messages now opens it minimized by itself, so your conversations and servers fill the list on their own; leaving the screen — or starting a game — closes it again, so nothing stays open behind and nothing weighs on the game. A Discord you opened yourself is never closed, only the one the launcher opened. Without Discord installed nothing changes: the web page works as before. Settings › Users and Accounts › Social can turn it off, and the list still needs Discord connected once in Settings › Discord."],
        ],
      },
      {
        id: 'fixes', icon: 'check', title: 'Fixes',
        items: [
          ["The Keyboard Opens Ready to Type", "In Friends and Messages, opening the keyboard over a conversation left the pad dead until a mouse click woke it: the conversation page was still holding the window focus. Now the focus comes back to the launcher before the keyboard opens, so it opens already working on the pad, no mouse needed."],
          ["Game News Never Goes Empty Again", "The Game News card came back blue and empty: the free translation service limits by internet address and can already be at its limit before the launcher asks, and every untranslated headline was being dropped. Now a limit starts a quiet cooldown instead of retrying into it, trying again keeps the translations already done, the last good news in your language is held, and if nothing can be translated the card shows the news as the developer wrote it, with a note saying so, instead of an empty blue card."],
          ["Back to the App, For Real", "With an app open, going Home from the quick menu and then picking the app in Running Apps did nothing: the app took the focus behind the launcher's own full-screen window and never showed. Returning now retries and checks the app really is in front, and the launcher steps aside — minimized — so nothing of it covers the app. If it still can't, it says so instead of the press doing nothing."],
        ],
      },
    ],
  },
  '2.46.0': {
    from: '2.45.0',
    sections: [
      {
        id: 'social', icon: 'friends', title: 'Friends and Messages',
        items: [
          ["The Launcher’s Own List First", "Friends and Messages now opens on the launcher’s own social list, like the quick menu’s: Steam friends with who is online and playing, Discord conversations and servers with their text channels, all easy on the pad. Choosing a conversation opens that conversation’s web page inside the launcher to read and write; going back closes it for good, so nothing stays open behind. Without Discord connected or Steam Friends set up, the list still offers each service’s web page directly."],
          ["A Pointer You Can Aim With", "The pointer in a conversation’s web page was too fast and hard to move on the TV. It is slower now, and Settings › Users and Accounts › Social has Pointer Speed in Conversations — Slow, Normal or Fast — so you can leave it the way you like."],
        ],
      },
      {
        id: 'fixes', icon: 'check', title: 'Fixes',
        items: [
          ["Steam Minimizes When the Game Starts", "When a game starts, Steam’s window now minimizes by itself instead of staying in front. Steam keeps running hidden, so the game never closes with it — no more closing Steam by hand and losing the game too. Settings › Games › Game Launch can turn it off."],
          ["The Mod Manager Shows in Running Apps", "A tool opened by a shortcut batch file — like the FIFA Mod Manager behind your FC 26 mod shortcut — never appeared in Running Apps, so there was no way to close it from the quick menu. The launcher now reads which program the shortcut starts, so it shows there like DS4Windows and MSI Afterburner, with its Close row."],
        ],
      },
    ],
  },
  '2.45.0': {
    from: '2.44.0',
    sections: [
      {
        id: 'social', icon: 'friends', title: 'Friends and Messages',
        items: [
          ["Steam and Discord by Text, in One Screen", "A new Friends and Messages screen lives in both modes: the icon at the top of Home and the Friends card in Explore on PS5, and a shortcut card on Xbox Home. Behind it is each service's own web version — Discord Web with your servers, groups and channels, and Steam Chat on the web — so reading and writing by text works right there, even with no friends added yet. L1 and R1 switch tabs, the right stick moves the pointer, cross clicks, a text field gets the keyboard and square sends the message."],
          ["Nothing Open Behind, Ever", "No Steam or Discord app stays open behind the launcher and nothing polls them in the background. Sign in once inside the screen and the session stays saved on this PC; leaving the screen closes the page for good, and switching tabs closes the other one too. While the screen is open the page weighs like a browser tab, and with a game running it does not exist at all. Settings › Users and Accounts › Social picks the tab it opens on and can sign either service out."],
        ],
      },
      {
        id: 'avatar', icon: 'user', title: 'Avatar',
        items: [
          ["Dressing No Longer Freezes the Animation", "Trying a piece on in the editor put it on him at once, but then the animation froze for a few seconds while the turning preview re-exported behind him. That automatic export is gone: he keeps moving in the new clothes, and the turning preview only exports when you press LT or RT to spin him, with the preparing note showing while it happens."],
        ],
      },
    ],
  },
  '2.44.0': {
    // From 2.42.0, not 2.43.0: V43 never published (its build failed on a
    // test), so its fixes ship here and its notes ride along below.
    from: '2.42.0',
    sections: [
      {
        id: 'xbox', icon: 'sparkle', title: 'Xbox Mode',
        items: [
          ["The Whole Launcher, Xbox Style", "Settings › Appearance › Interface now switches the whole launcher between PS5 and Xbox Series X|S, right away, whenever you like. Xbox Home has your profile and avatar at the top, the game's art full screen, the row of blocks filling the width with the focused one big, and the shortcut cards underneath: My Games and Apps, Store, News and Personalize Home. Down goes to the cards, down again to the game's buttons, and Y searches."],
          ["Guide, Settings, Library and Stores", "The quick menu becomes the Xbox Guide sliding in from the left — LB and RB switch its tabs, and the game still freezes behind it exactly as before. Settings gets categories on the left and options on the right with green switches, the library becomes My Games and Apps with its menu on the left, and the Steam and Epic stores take the Xbox store look. Boot is black with a green glow, navigation sounds are short Xbox-style blips, and the avatar stands beside your profile with all his animations."],
          ["Close an App From Running Apps", "The Running Apps screen in the quick menu now has a Close row under each app — DS4Windows, MSI Afterburner and friends — and Options on an app does the same. It asks first, then closes only that app. It works the same in PS5 mode and in the Xbox Guide, and nothing ever closes an app on its own."],
          ["Each Mode Keeps Its Own Things", "Nothing is lost switching: your games, library and settings are the same in both, the PS5 design, themes and golden effects wait untouched in PS5 mode, and Xbox keeps its own background effect (Waves, Ribbons or Ripple) and accent colour in Appearance. It all pauses while a game runs, so it costs nothing in game."],
        ],
      },
      {
        id: 'avatar', icon: 'user', title: 'Avatar',
        items: [
          ["More Animations, No Repeats", "He gestures much more often on Home, the Steam and Epic tiles and Apps, drawing from everything the avatar project offers instead of the same three or four. Nothing plays twice in a row, and on a game the main animation still matches the game — football on FC — with the theme's other animations in between, so it is not kick, kick, kick any more. Mario, Minecraft and friends celebrate and jump instead of punching, and a horror game scares him instead of making him crawl."],
          ["Same Size, Always", "He no longer grows and shrinks: the camera stays put during jumps, and when a prop performs online — the football, the lightsaber — he keeps the exact size he stands at the rest of the time. Props also stopped appearing out of nowhere on Home; they belong to their game now, or to triangle by hand."],
          ["Clothes Show at Once, Bigger in the Shop", "Trying a piece on now shows it on him in seconds instead of one or two minutes: he wears it live while the turning preview catches up behind. The clothing pictures in the editor list grew a lot, with bigger names, so you can actually see what each piece is on the TV."],
        ],
      },
      {
        id: 'fixes', icon: 'check', title: 'Fixes',
        items: [
          ["Game News Loads Again", "Game News said there was no news and trying again changed nothing: translating twenty headlines at once tripped the translation service's limit and every item was dropped. Now they translate in small batches, one after another, and pressing to try again really reloads instead of showing the same empty card."],
        ],
      },
    ],
  },
  '2.43.0': {
    from: '2.42.0',
    sections: [
      {
        id: 'avatar', icon: 'user', title: 'Avatar',
        items: [
          ["More Animations, No Repeats", "He gestures much more often on Home, the Steam and Epic tiles and Apps, drawing from everything the avatar project offers instead of the same three or four. Nothing plays twice in a row, and on a game the main animation still matches the game — football on FC — with the theme's other animations in between, so it is not kick, kick, kick any more. Mario, Minecraft and friends celebrate and jump instead of punching, and a horror game scares him instead of making him crawl."],
          ["Same Size, Always", "He no longer grows and shrinks: the camera stays put during jumps, and when a prop performs online — the football, the lightsaber — he keeps the exact size he stands at the rest of the time. Props also stopped appearing out of nowhere on Home; they belong to their game now, or to triangle by hand."],
          ["Clothes Show at Once, Bigger in the Shop", "Trying a piece on now shows it on him in seconds instead of one or two minutes: he wears it live while the turning preview catches up behind. The clothing pictures in the editor list grew a lot, with bigger names, so you can actually see what each piece is on the TV."],
        ],
      },
      {
        id: 'fixes', icon: 'check', title: 'Fixes',
        items: [
          ["Game News Loads Again", "Game News said there was no news and trying again changed nothing: translating twenty headlines at once tripped the translation service's limit and every item was dropped. Now they translate in small batches, one after another, and pressing to try again really reloads instead of showing the same empty card."],
        ],
      },
    ],
  },
  '2.42.0': {
    from: '2.41.0',
    sections: [
      {
        id: 'avatar', icon: 'user', title: 'Avatar',
        items: [
          ["Animations by Themselves, Matching the Game", "He no longer waits for triangle: his animations run by themselves, and the main one matches the game in focus — football on FC, driving on a racing game, the lightsaber on Star Wars, a punch on a fighting game. With the PC online the game's own prop performs; without internet the saved animation plays, with no error. Triangle still switches by hand, and no animation is cut in the middle any more: each one runs to its end before the next starts. Nothing of it runs while a game is open."],
          ["Big Borders, Nothing Cut", "His area on Home grew a lot on every side, so a big animation — a lightsaber swung wide, a kick, a jump — has room and nothing cuts at an invisible edge. He stays the same size, in the same spot."],
          ["Editor Opens on the Preview", "Editing the avatar now opens straight on the big preview, with no fixed figure standing behind it. Dressing updates the preview, L2 and R2 spin him, and Options brings the live avatar back if you want it."],
        ],
      },
      {
        id: 'games', icon: 'gamepad', title: 'Games',
        items: [
          ["The Game Freezes Behind the Quick Menu", "Opening the quick menu now freezes the game itself, so it stops behind the menu instead of running on — God of War kept going before. It unfreezes when you close the menu, go back to the game or close the game, so it is never left frozen. The option lives in Settings › Games › In-Game Overlay, as Freeze the Game When the Quick Menu Opens, and it starts on. Games with anti-cheat are never frozen, Apps are never frozen, and an online game can disconnect while frozen, so turn it off for those."],
        ],
      },
    ],
  },
  '2.41.0': {
    from: '2.40.0',
    sections: [
      {
        id: 'avatar', icon: 'user', title: 'Avatar',
        items: [
          ['Alive on the Quiet Screens', 'On Home and Explore he waves you back, looks at the cards, celebrates a finished download or an achievement, stretches in the morning and yawns late at night. Left alone for a while he gets bored, and if you really leave him, he falls asleep — any button wakes him.'],
          ['No More Cut-Off Head', 'When he jumps in a gesture his head no longer leaves the top of his area, and he no longer stands on the dark start screen before the press-PS screen — he only shows up at the right moment.'],
          ['His Own Animations, and Props Online', 'Every gesture is now one of the avatar project\'s own animations — waving, clapping, celebrating, laughing and the rest of its library — and with the PC online he now and then performs with a real prop, like juggling a football. Saving him also exports his action animations (kicking, driving, punching and friends) to this PC, so they play offline too. Nothing of it runs while a game is open.'],
          ['Find Clothes Fast, Spin With L2 and R2', 'The editor gained quick filters and a search in Portuguese — type "manga longa" and the long-sleeved tops show up. L2 and R2 now spin him in the editor too, so you can see the outfit from every side.'],
        ],
      },
      {
        id: 'settings', icon: 'palette', title: 'Settings',
        items: [
          ['Settings in the Right Places', 'Every option moved to the tab its purpose belongs to: a new Appearance tab for design, background and interface, a new Games tab for launching, the quick menu over games and performance, Bluetooth inside Accessories like on the console, and the Explore cards and clock under Home. Nothing was removed and everything you saved stays as it was.'],
        ],
      },
      {
        id: 'fixes', icon: 'check', title: 'Fixes',
        items: [
          ['Restart Comes Back Focused', 'Restart Launcher from the power menu now comes back already focused, no clicking needed to wake the controller up.'],
          ['Back to the Game After an Emergency', 'After the emergency return (L1 + R1 + Options), going back to the game from the quick menu works again instead of failing to switch to the game window.'],
          ['Delete Means Delete', 'Deleting in the file explorer now deletes for good instead of sending things to the Recycle Bin — no cleaning the bin in Windows afterwards. It still asks first, and system folders stay protected.'],
          ['Game Folders Find the Right Program', 'Your game folders are searched deeper for the game program, and when a folder has several candidates the launcher marks the game instead of silently picking a wrong one: choose the right program once in the game options and the choice is remembered on every scan.'],
          ['Stores Try Again', 'When the Steam or Epic store cannot be reached, the error now says so in plain words and offers Try Again right there, and Options gained Refresh Store to reload a store whenever you want.'],
          ['What’s New Card Leaves', 'The version card on Explore no longer stays after you have already updated and seen it.'],
        ],
      },
    ],
  },
  '2.40.0': {
    from: '2.39.0',
    sections: [
      {
        id: 'menus',
        icon: 'power',
        title: 'Quick Menu',
        items: [
          ['An App Tray in the Quick Menu', 'Running apps no longer stand loose in the quick-menu bar. They live in a tray, like the Windows one: one little arrow beside the game, and opening it shows DS4Windows, MSI Afterburner and the rest running. Picking one brings its window forward or opens its interface. Apps are still never closed, paused or suspended, and games are untouched.'],
          ['Close Stores Names the Open Ones', 'Closing the stores now says which ones were really open — Steam and EA App, say — instead of naming all four every time. If none was open, it says so.'],
          ['Emergency Return to the Launcher', 'Stuck in a game where neither the quick menu nor the Xbox windows show — a game with no controller support holding the screen? Hold L1, R1 and Options together for two seconds and the launcher comes back to the front, without closing the game. The sequence is also in Settings › Accessories › Shortcuts and in the User Guide.'],
          ['Emergency Force-Close', 'If a game holds the screen so hard that even the emergency return (L1 + R1 + Options for two seconds) cannot take it back, hold L1, R1 and Share together for three seconds: the game is closed by force and the launcher comes back to the front, no restarting the PC. Unsaved progress is lost, so it is the last resort. Apps like DS4Windows and MSI Afterburner are never closed, and with no game running it just brings the launcher forward. The sequence is also in Settings › Accessories › Shortcuts and in the User Guide.'],
        ],
      },
      {
        id: 'files',
        icon: 'folder',
        title: 'Files',
        items: [
          ['A File Explorer in Settings', 'Settings › Storage › Files opens a file explorer like the Windows one, driven by the controller: open, copy, cut, paste, move and delete files and folders without leaving the launcher. Copy or Cut marks the item, Paste here lands it in the folder you are in, and a cut only leaves once the paste succeeds. Deleting asks first and goes to the Recycle Bin, so it can be undone in Windows; system folders are protected and say so instead of letting anything vanish.'],
          ['Music Volume per Game', 'Options › Theme Music › Music Volume sets each game’s theme volume on its own, 0 to 100%, saved on the game and heard at once while you adjust it. Games without their own volume follow the general setting.'],
          ['Your Own Game Folders', 'Settings › Library › Game Folders now suggests D:\\Jogos and C:\\Jogos right there, one press to add. Folders you add are searched for games just like the stores — each sub-folder is one game, its main program detected and installers ignored — and Scan Now searches the stores and your folders together. Removing a folder takes its games out of the library and deletes no files.'],
        ],
      },
      {
        id: 'avatar',
        icon: 'user',
        title: 'Avatar',
        items: [
          ['Direct Commands', 'Whenever the avatar is on Home he answers straight away, no mode to enter: LT and RT spin him, X waves, Y plays a gesture — and the launcher behind him does not move. The buttons that did nothing on the television were sending the wrong call to the live figure; that is fixed, and he stands back near his old spot on Home, a touch higher so his phrases clear the cards, without the washed-out light around him, and his hands no longer cut off at an invisible wall when he opens his arms.'],
          ['Where the Avatar Appears', 'By default he now stands only on the main tab and the Steam and Epic store tiles, instead of over a game’s progress and achievements. Settings › Users and Accounts › Avatar › Where the Avatar Appears can put him on every tab, Games and Apps included.'],
          ['He Steps Aside', 'Rolling down into Explore’s cards, the avatar now slides aside with the scroll instead of standing fixed while the cards pass under him. Roll back up and he returns to his spot.'],
          ['Avatar on Start-Up', 'Settings › Users and Accounts › Avatar gained Avatar on Start-Up. Off, he only appears on Home, instead of flashing up on the start screens and vanishing again.'],
          ['A Tidy Editor', 'The editor is organised in three tabs — Clothes, Face and Body — each with its own sections, one step per press instead of jumping down the list, and only the big avatar on show, no little preview. The wardrobe now shows the chosen body’s items (plus unisex ones) instead of mixing men’s and women’s together.'],
        ],
      },
    ],
  },
  '2.39.0': {
    from: '2.38.0',
    sections: [
      {
        id: 'avatar',
        icon: 'user',
        title: 'Avatar',
        items: [
          ['Your Avatar, Standing on Home', 'The Xbox 360-style avatar stands on Home and the welcome screen, beside your name, waving as you arrive. Dress it in Settings › Users and Accounts › Avatar › Edit Avatar: clothes, glasses, hats, gloves, shoes, props, colours, face and body, with thousands of items to pick from.'],
          ['Saved on This PC', 'The saved avatar lives on this PC, so it shows even without internet. Only dressing it in the editor needs a connection. It pauses and unloads while a game runs, and turning Avatar off in Settings removes it from everywhere and loads nothing. Powered by 360sona.'],
          ['Spin and Play With Him', 'LT and RT spin the avatar on Home and the welcome screen, all the way round. X makes him wave, Y plays a gesture — applause, a cheer, a pose — and clicking him pokes him too. In the editor, LT / RT opens a turning preview of the look you are dressing, and he celebrates when an achievement lands while he is on screen.'],
          ['Wardrobe Names in Portuguese', 'The editor now names its items in Portuguese — glasses, jackets, colours and styles translated, proper names kept as they are. Translations are remembered on this PC, so they show at once next time, even without internet.'],
        ],
      },
      {
        id: 'menus',
        icon: 'power',
        title: 'Quick Menu',
        items: [
          ['Apps in the Quick Menu', 'Apps running in the background — DS4Windows, MSI Afterburner and the rest — now stand in the quick menu beside the game. Picking one brings its window forward, or opens its interface when it is sitting in the tray. Apps are still never closed, paused or suspended.'],
          ['Tray Apps Open Their Interface', 'Clicking DS4Windows or MSI Afterburner while they already run in the background now opens their interface instead of doing nothing.'],
        ],
      },
    ],
  },
  '2.38.0': {
    from: '2.37.0',
    sections: [
      {
        id: 'explore',
        icon: 'image',
        title: 'Explore',
        items: [
          ['Temperatures in This PC', 'The bottom of the This PC card swapped the Windows version line for temperatures, processor first: the CPU read from MSI Afterburner while it runs in the background, the graphics card straight from AMD’s driver and the motherboard thermal zone Windows reports, updating every second. With Afterburner closed the card says to open it instead of inventing a number — anything that is not really read stays out.'],
        ],
      },
    ],
  },
  '2.37.0': {
    from: '2.36.0',
    sections: [
      {
        id: 'menus',
        icon: 'power',
        title: 'Quick Menu',
        items: [
          ['Holding PS Is Xbox’s Alone', 'Holding the PS button still opened our quick menu alongside the Xbox windows when you were in the launcher: the helper already waited for a short tap, but the launcher’s own controller reading fired on the press. Now every road decides on release — a short tap opens our menu, holding PS opens only Xbox, in the launcher just as in a game.'],
          ['Back to Game in the Quick Menu', 'The running game’s panel in the quick menu now starts with Back to Game, above Game Details and Close Game. Went out to Home with the game still open? Open the quick menu, pick Back to Game, and you are back in it — over the game itself it just closes the menu and hands the controller straight back, freezing the launcher again as always.'],
        ],
      },
      {
        id: 'explore',
        icon: 'image',
        title: 'Explore',
        items: [
          ['The Cards Pass by Themselves', 'What’s New, Game News and Most Played now advance on their own in Explore, each on its own clock, so the screen keeps moving without you pressing L1 / R1. They only move while Explore is in front with no game running, a manual L1 / R1 holds that card still for a while, and Settings › Appearance can turn it off.'],
          ['This PC, With the Real Clock', 'The This PC card already read your processor, graphics card, memory and system straight from Windows; now it also shows the processor’s real clock right now, updating every second beside the base clock — turbo above it, idle below. Anything Windows will not say is still left out instead of invented.'],
        ],
      },
    ],
  },
  '2.36.0': {
    from: '2.35.0',
    sections: [
      {
        id: 'menus',
        icon: 'power',
        title: 'Quick Menu',
        items: [
          ['The Controller Moves in the Quick Menu Again', 'In a game the quick menu opened and closed, but the controller would not move in it — only the keyboard did — and after a couple of tries the game and the menu froze together. The controller now reaches the menu by two roads at once: the helper reports every button all the time, the same way it already reported the PS button, and the menu page reads the controller itself while it has the focus. Either road alone moves the menu, and the same press arriving by both still moves it once. Coming back to the launcher with a game still open also gives the page its focus back on its own, so the controller moves there without needing a mouse click first.'],
        ],
      },
    ],
  },
  '2.35.0': {
    from: '2.34.0',
    sections: [
      {
        id: 'menus',
        icon: 'power',
        title: 'Quick Menu',
        items: [
          ['A Tap for Our Menu, a Hold for Xbox', 'The quick menu still was not right: it sometimes closed by itself, holding the PS button to open the Xbox app switcher opened our menu too, and in a game the controller would not move in it while the keyboard did. Now a short tap on PS opens and closes our menu, and holding PS is left to Xbox alone. The same press arriving twice — the real controller and DS4Windows’ virtual Xbox pad — no longer closes the menu it just opened, the controller buttons are handed to the menu before it shows and kept handed over while it is up, and switching to the launcher with a game behind it closes the menu quietly and stays in the launcher instead of throwing you back into the game.'],
        ],
      },
    ],
  },
  '2.34.0': {
    from: '2.33.0',
    sections: [
      {
        id: 'menus',
        icon: 'power',
        title: 'Quick Menu',
        items: [
          ['The Quick Menu Opens Again, Everywhere', 'The last version broke the quick menu: pressing the PS button in a game or an app did not show it, the controller stopped answering in the game, and pressing PS back in the launcher returned to the game instead of opening the menu. The menu is now only asked to open once its window is up and its page awake, it is checked from that moment, and a menu that never answers is cleared on the spot with the controller handed straight back. PS in the launcher opens the quick menu again, and closing a menu while you are in the launcher never throws you back into the game.'],
        ],
      },
    ],
  },
  '2.33.0': {
    from: '2.32.0',
    sections: [
      {
        id: 'explore',
        icon: 'image',
        title: 'Explore',
        items: [
          ['Game News in Your Language', 'The Game News card was coming through all in English, because Steam only sends those announcements in the language the publisher posted them. Now the title and summary are translated into your language before the card shows, and anything that cannot be translated is left out instead of showing in English.'],
        ],
      },
      {
        id: 'menus',
        icon: 'power',
        title: 'Quick Menu',
        items: [
          ['The Quick Menu Answers Again', 'Pressing the PS button during a game could open the quick menu frozen, with the controller doing nothing in it. The controller buttons now reach the menu the moment it shows, and the launcher checks the menu page actually woke up: if it does not answer, it wakes it again, and failing that closes the menu and hands the game back instead of leaving it open and frozen. Closing the menu still freezes the launcher again at once, so the game keeps the whole processor.'],
        ],
      },
    ],
  },
  '2.32.0': {
    from: '2.31.0',
    sections: [
      {
        id: 'appearance',
        icon: 'image',
        title: 'Appearance',
        items: [
          ['The PS5 Effect Follows the Game', 'With Effect Colour on Automatic, the PS5 Effect now takes the colours of the game or theme you are on, changing as you move between games, just like the other console effects. Pick a colour by hand and it still wins; with no game colour to follow, the flakes keep the console’s own golden and blue.'],
        ],
      },
    ],
  },
  '2.31.0': {
    from: '2.30.0',
    sections: [
      {
        id: 'library',
        icon: 'gamepad',
        title: 'Library',
        items: [
          ['Set Up Before Downloading', 'A game that is not installed yet now has the settings that make sense before downloading, in its Options: Theme Music, Pause in Menus and the controller choice, just like an installed game. They are saved and already in place when the game is installed. What only makes sense with the game on the PC stays with the installed games.'],
        ],
      },
      {
        id: 'performance',
        icon: 'power',
        title: 'Performance',
        items: [
          ['Performance Mode, If You Want It', 'Settings › System now has Performance Mode, made for a weak processor. Turn it on and, when a game opens, the launcher closes the other stores, pauses the downloads that can be paused, gives the game high processor priority and switches Windows to the High performance power plan while you play. When the game closes, everything goes back to how it was. Tools in Apps, like DS4Windows, are never closed, an Epic download cannot be paused from outside so Epic stays open while it downloads, and if any part fails the game still opens. It comes turned off; each part can be turned off on its own.'],
        ],
      },
      {
        id: 'appearance',
        icon: 'image',
        title: 'Appearance',
        items: [
          ['Finding a Background That Works', 'Choosing a Home background from SteamGridDB got smarter: searching “gta 5” now finds Grand Theft Auto V first instead of a pile of mods, with many more games to scroll through and many more background pictures per game. And there is a new Official Steam Art choice in the same menu, which uses the game’s own official Steam background when SteamGridDB comes up short.'],
          ['The PS5 Effect, Anywhere', 'The console’s own background particles — the golden and blue flakes rising and floating out of focus — can now be picked by hand as PS5 Effect in Settings › System › Appearance › Theme Effect, over any theme or background, not just on the PS5 design. It keeps its own colours, or takes the Effect Colour if you pick one, and pauses while a game is running.'],
        ],
      },
    ],
  },
  '2.30.0': {
    from: '2.29.0',
    sections: [
      {
        id: 'startup',
        icon: 'power',
        title: 'Start-Up',
        items: [
          ['Only the PS Button', 'The “Press the PS button on your controller” screen now answers to that button only — the Guide/Home button, including a PS4 controller through DS4Windows. Every other controller button does nothing there, just like a real console. With no controller connected, Enter or a click still gets through.'],
        ],
      },
      {
        id: 'menus',
        icon: 'power',
        title: 'Power Menu',
        items: [
          ['Restart the Launcher', 'The Power menu now has Restart Launcher: it closes and opens again right away, same folder and version, without restarting the PC or leaving Xbox mode.'],
        ],
      },
    ],
  },
  '2.29.0': {
    from: '2.28.0',
    sections: [
      {
        id: 'update',
        icon: 'download',
        title: 'Software Update',
        items: [
          ['Updates Without Leaving Xbox Mode', 'Updating no longer needs the launcher to close first, so Xbox mode (AnyFSE) cannot reopen it in the middle and block the install. The new files go in while the old launcher is still open, and only then does it restart into the new version. No leaving Xbox mode, no restarting the PC.'],
          ['If It Fails, Nothing Closes', 'If an update cannot install, the launcher stays open on the previous version and says why in Software Update, instead of closing and coming back on the old version.'],
        ],
      },
    ],
  },
  '2.28.0': {
    from: '2.27.0',
    sections: [
      {
        id: 'update',
        icon: 'download',
        title: 'Software Update',
        items: [
          ['Installs Are Checked', 'Updating now waits for the launcher and its helper to really close, replaces the program files, and checks the new files are in place before starting again. If another copy opens in the middle, it is closed and the swap tries again.'],
          ['Failures Say Why', 'If an update cannot install, the previous version still comes back — but now the launcher says why in plain words in Software Update, instead of silently returning to the old version.'],
        ],
      },
    ],
  },
  '2.27.0': {
    from: '2.26.0',
    sections: [
      {
        id: 'update',
        icon: 'download',
        title: 'Software Update',
        items: [
          ['Real Update Notes', 'What’s New for an update now lists what the version brings, changes and fixes, before you install it and after. No more generic text saying nothing.'],
          ['Nothing to Type', 'The notes come from the version itself when it is published, so nobody has to type what changed by hand. Anything typed still appears together with them.'],
        ],
      },
      {
        id: 'apps',
        icon: 'bag',
        title: 'Apps',
        items: [
          ['Apps Open Like Apps', 'Opening a tool from the Apps tab — DS4Windows, MSI Afterburner, a shortcut — no longer goes through the game path: no launch screen and no “Can’t switch to the game window” error when it is already running in the background or the tray. It just opens, or brings its window forward if it has one.'],
        ],
      },
    ],
  },
  '2.26.0': {
    from: '2.25.0',
    sections: [
      {
        id: 'home',
        icon: 'fHome',
        title: 'Home Screen',
        items: [
          ['Pin a Game to Home', 'Options on any game now has Add to Home Screen: even a game you own but haven’t downloaded stays on Home, with its download badge, ready to install when you press it. Remove from Home Screen takes it back off.'],
          ['Clock Position', 'Settings › System › Appearance now chooses where the clock and date sit at the top: before or after the search, settings and profile buttons.'],
        ],
      },
    ],
  },
  '2.25.0': {
    from: '2.24.0',
    sections: [
      {
        id: 'update',
        icon: 'download',
        title: 'Software Update',
        items: [
          ['Updates From Our Own Launcher', 'Settings › System › Software Update now checks our own GitHub (Edleylima/PS5-GameLauncher) and updates the launcher by itself: download, close, replace the program files and start again. It never updates from the original launcher.'],
          ['Your Things Stay', 'Settings, library, artwork, downloaded trailers and ps5assets are never touched by an update, and a backup of the previous version is kept: if anything goes wrong, it is restored.'],
          ['Our Version Numbers', 'The launcher now shows our numbering everywhere: this is V25.'],
        ],
      },
    ],
  },
  '2.0.0': {
    from: '1.3.0',
    sections: [
      {
        id: 'highlights',
        icon: 'sparkle',
        title: 'Highlights',
        items: [
          ['The PS5, from Its Own Code', 'Particles, light, focus, sounds and animations are rebuilt from the PS5’s own shaders, layouts and timings.'],
          ['PS5 Files in the Download', 'The SST font and the PS5’s icons, sounds, music and backgrounds now come with the launcher.'],
          ['Steam Store', 'Browse Steam the way you browse PlayStation Store: Latest, Collections, Deals, Browse and Search.'],
          ['Trophies', 'Your Steam achievements as PS5 trophies: on Home, in the game hub, in a full list and as pop-ups.'],
          ['Epic Games, Complete', 'Epic games you own show in your library even when they aren’t installed, and their downloads show live.'],
          ['A PS5 Start-Up', 'The PS5’s cold boot when Windows starts the launcher, and Home building itself in after you pick a user.'],
        ],
      },
      {
        id: 'startup',
        icon: 'power',
        title: 'Start-Up',
        items: [
          ['Cold Boot', 'When Windows starts the launcher, the PS5’s start-up plays: the particles gather, the light comes up and you’re asked to press the PS button, with the PS5’s chime and music. Settings › System › Startup turns it off.'],
          ['Home Builds In', 'After you pick a user, Home puts itself together as on the PS5: the row, the top bar and the game’s art come in one after another.'],
          ['Controller Battery', 'Once Home is up, your controllers’ battery levels pop up under the clock.'],
          ['Waking and Leaving', 'Waking your PC with the launcher open plays the PS5’s rest mode sound, and Exit Launcher plays its log-out sound.'],
        ],
      },
      {
        id: 'look',
        icon: 'palette',
        title: 'Look and Feel',
        items: [
          ['Particles and Light', 'The background light and particles follow the PS5’s own presets in every design: on Home, in Settings, on the welcome screen and in the setup.'],
          ['Focus', 'The focus has the PS5’s colours and drifting light, and pressing ✕ presses it in the way the PS5 does.'],
          ['The Launch Ripple', 'Starting a game sends out the PS5’s own ripple. Continue on a running game ripples out of the button with the game’s picture.'],
          ['30th Anniversary Designs', 'Pick a PlayStation, PS2, PS3 or PS4 design in Settings › System › Appearance. Each changes the light, colours, particles, art and cursor sounds.'],
          ['Text and Panels', 'Text uses the PS5’s sizes and weights, and menus, pop-ups and the quick menu sit on the PS5’s panels.'],
        ],
      },
      {
        id: 'home',
        icon: 'fHome',
        title: 'Home and Trophies',
        items: [
          ['Game Row', 'Tiles have the PS5’s sizes, spacing and corners, and the background art changes over with the PS5’s own swap.'],
          ['Game Page', 'Pressing down from Play raises the game’s page as on the PS5. After a move, the logo and Play come back in on the PS5’s timing.'],
          ['Explore', 'Explore’s widgets follow the PS5’s Welcome Hub, with its backgrounds to choose from.'],
          ['Trophies', 'A game’s achievements show in a trophy box on Home and in the game hub, with the progress you’ve made.'],
          ['Trophy List', 'Sort by Recently Unlocked or Rarest First. Hidden trophies stay hidden until you unlock them, and each shows how many Steam players have it.'],
          ['Trophy Pop-Ups', 'Unlocking an achievement shows the PS5’s trophy pop-up, with its sound.'],
        ],
      },
      {
        id: 'store',
        icon: 'bag',
        title: 'Steam Store',
        items: [
          ['Laid Out Like PlayStation Store', 'Latest, Collections, Deals and Browse along the top, with Search beside them. Settings › Home Screen › Show Steam Store puts its tile next to Explore.'],
          ['Game Pages', 'Art, price, pictures, editions, add-ons and details. Games you own say In Your Library.'],
          ['Deals and Release Dates', 'Deals show everything that’s on sale, and upcoming games show their date the way the developer set it.'],
          ['Buying Stays in Steam', 'Buying opens the game’s page in the Steam app. Free games and games you own download like the rest of your library.'],
        ],
      },
      {
        id: 'library',
        icon: 'download',
        title: 'Library and Downloads',
        items: [
          ['Game Library', 'The library has been reworked: its section shows as you move to it, with clearer grid icons.'],
          ['Options Menu', 'A game’s Options menu follows the PS5’s: Close Game first while it’s running, then Rename and Delete, then the launcher’s own options.'],
          ['Your Epic Games', 'Epic games you own but haven’t installed are in your Game Library, read from the Epic Games Launcher without signing in. Download opens Epic’s install window.'],
          ['Live Epic Downloads', 'Epic installs and updates show in Downloads, on the game’s tile and in the quick menu, with progress, speed and time left, like Steam’s.'],
          ['File Browser', 'The file browser opens as a window over the dimmed screen, with new animations.'],
        ],
      },
      {
        id: 'menus',
        icon: 'qmBell',
        title: 'Menus and Notifications',
        items: [
          ['Notifications', 'Rebuilt on the PS5’s templates: its sizes and layouts, round pictures for people, and the PS button on notifications you can open.'],
          ['When They Show', 'Notifications wait for Home and sit under the clock while Home’s top row is showing. Display Time goes from Short (3 s) to Extra Long (20 s).'],
          ['Quick Menu', 'Looks and moves like the PS5’s control center, with its cards and a music card with a seek bar and playback buttons.'],
          ['Profile and Power', 'The profile menu opens as on the PS5, and Switch User goes back to the welcome screen. Power options come in the PS5’s order, each with a description.'],
          ['On-Screen Keyboard', 'The PS5 keyboard’s sizes and focus, Shift and Caps Lock as on the PS5, and its error sound.'],
          ['Settings', 'Settings follow the PS5’s order and names, with a description on every option, and messages use the PS5’s wording.'],
        ],
      },
      {
        id: 'sound',
        icon: 'fSound',
        title: 'Sounds and Haptics',
        items: [
          ['The PS5’s Sounds', 'Menus, dialogs, notifications, the keyboard and trophies play the PS5’s own sounds, at the moments the PS5 plays them.'],
          ['Music', 'The start-up screens play the PS5’s own start-up music, and Home can play the PS5’s home screen music (Settings › Sound › Home Screen Music).'],
          ['30th Anniversary Sounds', 'The PS1 to PS4 cursor, accept and back sounds, as sound themes of their own.'],
          ['Menu Haptics', 'DualSense controllers feel moves and presses in the menus, as on the PS5.'],
        ],
      },
      {
        id: 'fixes',
        icon: 'check',
        title: 'Fixes',
        items: [
          ['Profile Pictures', 'Custom profile pictures show again instead of the default one.'],
          ['Quick Menu Icons', 'The quick menu’s icons no longer shift by a pixel when the focus leaves them.'],
          ['Notifications at Start-Up', 'Notifications no longer cover the start-up screens or the user select. "Updating library" waits until Home is up.'],
        ],
      },
    ],
  },
};

/** This version's notes, or null. */
export function notesFor(version) {
  return NOTES[version] || null;
}

/**
 * Every version's notes between the last seen one and this one, oldest
 * first, so updating while skipping versions (V60 straight to V62) shows
 * V61 and V62 together instead of only the latest. The chain is each
 * entry's `from`. A version whose notes are not in this build is named
 * plainly instead of skipped in silence. Null when already seen.
 * Returns { from, versions: [{ version, notes|null }], sections } with
 * each section tagged with its version for the What's New screen.
 */
export function notesSince(seen, version) {
  if (!version || seen === version || !NOTES[version]) return null;
  const chain = [];
  let cur = version;
  for (let guard = 0; guard < 100 && cur && cur !== seen; guard++) {
    const notes = NOTES[cur] || null;
    chain.unshift({ version: cur, notes });
    if (!notes) break;
    cur = notes.from;
    // Reached a version with no notes here that is not the seen one:
    // name it instead of jumping over it in silence.
    if (cur && cur !== seen && !NOTES[cur]) {
      chain.unshift({ version: cur, notes: null });
      break;
    }
  }
  const sections = [];
  for (const entry of chain) {
    if (entry.notes) {
      for (const section of entry.notes.sections) sections.push({ ...section, version: entry.version });
    } else {
      sections.push({
        id: `missing-${entry.version}`,
        icon: 'info',
        title: 'Notes Unavailable',
        version: entry.version,
        items: [[
          'Notes Unavailable Offline',
          'The changes of this version are not in this build and could not be read offline, so they are not shown here instead of being invented. The other versions around it are shown in full.',
        ]],
      });
    }
  }
  return { from: seen || chain[0].version, versions: chain, sections };
}
