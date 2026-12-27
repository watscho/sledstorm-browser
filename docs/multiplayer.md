# Playing with friends

## Host

Open the [macOS app](sled-storm-server.md#first-run) or start the
[Python source launcher](setup.md#start-and-stop). In the macOS app, select
**Multiplayer**, set the disc policy and race view, then click **Start Server**.
On either host, copy the full private HTTPS invitation once it is available.
Share it with your players. The `127.0.0.1` address is for the computer opening it.
If the room opens before the public address is ready, wait for **Copy Invite**
in the macOS launcher or retry **Copy invite link** in the browser.

Keep the hosting computer awake and the server running. The packaged room
can stay open with zero players. Python's browser-hosted mode uses the
creator's tab to run the room.

## Join

1. Open the full invitation in a [compatible desktop browser](platforms.md).
2. Choose personal graphics, audio and controls. Progression and camera mode
   come from the room.
3. In **Game files** or the join dialog, use a matching **CUE and eleven BIN
   tracks**, choose a **saved ZIP**, or select **Download from server** when
   available.
4. Click **Join Room** or **Join game**, wait for **LIVE**, and click the game to focus the
   keyboard.

Choose game files from the same PAL SLES-02194 disc, including every music
track. Dedicated rooms use the built-in BIOS. Browser-hosted players use the
same BIOS file or choose the built-in HLE option together.

## Disc downloads and browser storage

Where a room enables host downloads, the full archive includes the music
tracks. Each guest can make their own choice among the offered sources.

| Situation | What happens |
| --- | --- |
| Download cancelled or interrupted at the same address | Choose server download again to reuse verified chunks where the browser could store them. |
| Host restarts and gets a new Quick Tunnel address | Browser progress belongs to the old address. Choose the previously saved ZIP again on the new one. |
| Browser supports keeping file handles | The launcher can remember your selection per address. If access expires, **Join game** can ask for it again. |
| Browser uses a file input or refuses storage | Choose files again as needed. The download remains available where the host allows it. |

When the browser offers **Save a ZIP and join**, keeping the ZIP makes
future joins at a new address quicker. Progress appears in the join area.
Press **Cancel** while downloading to stop and return to **Game files**.
A deflated ZIP can use substantial additional memory. Prefer individual
tracks or a stored ZIP on a machine with limited RAM. See the
[server guide](sled-storm-server.md#disc-policy).

## Start a race

1. Let all racers connect before selecting a race.
2. If the game opens on the language screen, player 1 chooses a language and
   confirms with **S** in the Classic preset.
3. Choose **Start → Multiplayer quick race** in the original menus.
4. Each player presses **S** to register and confirms a rider. Player 1
   chooses the course and starts.
5. With Classic controls, steer with the arrows, hold **S** to accelerate,
   press **Enter** to pause and **W** to go back in menus.

A room has up to four controllers. On a verified PAL disc, the host chooses
**Race view** in the Mac launcher before pressing **Start Server**.
**Personal camera** gives each player their own racer's view and HUD, in
4:3 or widescreen. **Split screen** shows all racers in the original 4:3
layout. The view applies to everyone in the room. Stop and start the server
to change it.

## Steering over the internet

In a race your own sled answers as quickly as in single player. This works
while a message takes less than about half a second to the host and back.
On a slower connection your sled can jump after a turn. The other players'
turns still have to travel, so their sleds can shift slightly when they
change direction. Menus follow the room and feel the full delay of the
connection.

Everyone in a room runs the host's version, so guests have nothing to
update. If the race stutters on your computer, choose the **Performance**
preset and close other busy programs.

## Check your connection

Guests who joined through the invitation link can open **Performance**
below the game. **Connection** shows the round trip to the host, how often
the backup route was first and the longest gap between updates. Numbers
count from the moment you joined and refresh every five seconds while the
panel is open. In a race your own steering does not wait for the round trip.

To compare connections, play for a few minutes and click **Download
report**. Its `network` part has two sides. `guest` counts what arrived from
the host. `host` counts what arrived from you and holds the round trips.
The report contains no link, address or key.

## Reconnect or stop

A guest who joined through the invitation link has two routes to the host.
When the main one drops, the game goes on over the other one and connects
again by itself. When neither works for about six seconds, the game ends
and asks for the invitation.

Reopen the same invitation in the same browser at the same address and
rejoin. A dedicated room can reserve a controller during a race for the
returning player. A new lobby assignment can replace the previous
credential. In browser-hosted play the creator's tab must stay open.

To end a packaged room, click **Stop Server**. For Python
hosting, press **Ctrl+C** in the host terminal. The tunnel's temporary
invitation expires when hosting stops. If the host gets a new address,
use the new invitation.

[Controls and saves](browser-lobby.md) · [Verification](verification.md)
