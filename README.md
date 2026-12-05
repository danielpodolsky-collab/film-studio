# Film studio

A video editor that runs on your Mac. You write the script, add your video clips, cut the film, and add text, pictures, music and colour. Then you press one button to make the finished video.

Everything stays on your Mac. Nothing is uploaded.

**You need:** a Mac with an Apple chip (M1 or newer), Google Chrome, and an internet connection for the first start.

---

## 1. Download the studio (once)

You do not need git or any technical tools.

1. Open the link to this page that Daniel sent you. Sign in to GitHub.
   The page is private. If you see "404", you need a free GitHub account and Daniel's invite:
   accept the invite email from GitHub, then open the link again.
2. Click the green **Code** button near the top of the page.
3. Click **Download ZIP**.
4. Open your **Downloads** folder. Double-click the ZIP file if it is still a ZIP. You get a folder named **film-studio-main**.
5. Drag the **film-studio-main** folder to your **Documents** folder. Keep it there. Your films are saved inside it.

## 2. Install Python (once)

The studio is written in Python. A Mac does not include it.

1. Go to <https://www.python.org/downloads/macos/>.
2. Click the newest **Python 3.14** link, then **macOS 64-bit universal2 installer**.
3. Open the file you downloaded. Click **Continue** and **Agree** until it says the install is done.

If you skip this step, the studio opens this page for you and tells you what to do.

## 3. Start the studio

1. Open the **film-studio-main** folder.
2. Double-click **Start the studio**.

**The first time, macOS blocks the file.** This is normal for files from the internet. Do this once:

1. A box says that Apple could not check the file. Click **Done** (or **OK**). Do not click "Move to Trash".
2. Open **System Settings** (the grey gear icon) and click **Privacy & Security**.
3. Scroll down. Next to *"Start the studio" was blocked*, click **Open Anyway**. Type your Mac password if it asks.
4. Double-click **Start the studio** again and click **Open**.

A black Terminal window opens and shows what happens.
The first start downloads the parts the studio needs, so it takes longer.
When it is ready, the studio opens in your browser.

If macOS asks *"Terminal would like to access files in your Documents folder"*, click **Allow**.

**Keep the black window open while you edit. Close it to stop the studio.** Your work is saved all the time.

### If the double-click opens a text file instead

1. Open **Terminal** (press Cmd+Space, type `Terminal`, press Enter).
2. Type `zsh ` (the letters z, s, h and one space).
3. Drag the **Start the studio** file from Finder into the Terminal window.
4. Press Enter.

---

## 4. Make a film

1. **Name your film.** Click the title at the top left and type a new name.
2. **Write the script.** On the left, add scenes and lines. Click any text to change it.
3. **Add your clips.** On the right, press **Open the raw folder**. Copy your video files into that folder. Press **Scan the raw folder**.
4. **Cut.** Open a clip. Press **I** where the cut starts and **O** where it ends. Click a script line, then press **Enter** to add the cut.
5. **Watch the film.** Press **Tab** to switch between one clip and the whole film.
6. **Make the video.** Press **Render a draft** to check it. Press **Render the final** for the finished video.
   Then click **Watch the last render**. The video files are in the `renders` folder.

### Useful keys

| Key | What it does |
|---|---|
| Space | Play or stop |
| I / O | Start / end of a cut |
| Enter | Add the cut to the selected script line |
| S | Split a cut (or a sound) at the playhead |
| T | Add a text box on the picture |
| F | Freeze the frame for 2 seconds |
| Backspace | Delete what is selected |
| Cmd+Z | Undo |
| Cmd+C / Cmd+V | Copy and paste a cut, a text or a sound |
| Left / Right arrows | One frame back or forward (with Shift: one second) |

### Also in the studio

- **Text** on the picture, with colours, a box behind it, tilt, and rainbow letters.
- **Pictures and videos** on top of the film. Put them in the `images` folder and scan.
- **Music and sound effects.** Put them in the `sounds` folder and scan. Each sound has volume and fades.
- **Colour looks** for the whole film or one cut, in the **Look** tab.
- **Speed** from half speed to 8x, with normal-pitch sound.
- **Find the script lines:** the studio listens to your clips (on your Mac) and suggests cuts for each line.
  The first time, it downloads a speech model of about 2 GB.

## 5. Themes

The menu at the top right changes the colours of the studio:
**Studio (dark)**, **Daylight (light)**, **Hanukkah**, **Rosh Hashanah**, **Purim** and **Independence Day**.

A theme changes only the editor. Your film does not change.

---

## Where your work is

Everything is inside the **film-studio-main** folder:

| Folder | What is in it |
|---|---|
| `raw` | Your video clips. The studio never changes them. |
| `images`, `sounds` | Your pictures, music and sound effects |
| `renders` | The finished videos |
| `project` | Your edit. It saves by itself all the time. `project/history` keeps older copies. |

**Make a backup.** Copy the whole folder to a drive or to Google Drive from time to time.

## Get a newer version

Your films stay in your folder. Only the studio's program files change.

1. Stop the studio (close the black window).
2. Download the ZIP again (step 1). You get a new folder.
3. From the new folder, copy the **studio** folder and the loose files (**Start the studio**, `README.md`,
   `CLAUDE.md`, `requirements.txt`, `requirements-loose.txt`) into your old folder. Click **Replace** when asked.
4. Delete the new folder. Start the studio from your old folder as always.

## Something is wrong

| What you see | What to do |
|---|---|
| "NOT saved" under the title | The black window was closed. Double-click **Start the studio** again. Your changes wait in the browser tab. |
| Text boxes are missing in the video | Install Google Chrome from <https://www.google.com/chrome/>, then start the studio again. |
| "This Mac has an Intel chip" | This copy works on Apple-chip Macs only. Ask Daniel. |
| Something else | Take a screenshot of the black window and send it to Daniel. |

---

## Optional extras

**Ask Claude.** The bar at the bottom sends a request to Claude Code, if you use it.
Open Claude Code in this folder and say "check the inbox". The file `CLAUDE.md` tells Claude how the studio works.

**AI video edits (Runway Aleph).** A cut can be sent to Runway Aleph to change the picture with words.
This costs Runway credits. You need your own Runway API key, saved in a file named `runway.key` inside a `.secrets` folder.
Ask Daniel to set it up with you. Without a key, everything else works.

## Credits

Fonts: Plus Jakarta Sans and IBM Plex Sans Hebrew, both under the SIL Open Font License.
ffmpeg (downloaded on first start) is a static build by Martin Riedl, from <https://ffmpeg.martin-riedl.de>.
