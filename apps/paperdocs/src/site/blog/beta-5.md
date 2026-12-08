---
title: Do more with your computer(s). - Beta 5
date: 2026-12-08
author: pxlkt
image: /pictures/blog/beta-5/cover.jpg
summary: A new way to manage computers, a new panel, and more.
---

Paperboard is far from a complete app, and today marks a crucial point in deciding what Paperboard is. That starts with a rework of how using multiple computers works.

Previously, using Paperboard on multiple computers was fairly messy. Each computer could keep different files for different panels, and you'd have to switch between computers on the side rail to access them.

Now, I've completely overhauled how using multiple computers works.

- **One panel, multiple computers:** Have only one instance of a panel everywhere, and pick which computer a server starts on in the panel itself.
- **Redesigned launcher:** Opening Paperboard now opens a simplified and iconic app grid, putting all your panels just a click away. Scroll down to access your Home, which works the same as always.
- **Easier pairing:** Paperboard now takes advantage of SSH when available. If an SSH key is available, the app installs the server daemon on the device and pairs it in just one click.
- **One unified mesh:** Every computer is paired to every other, which brings real benefits: pick another paired computer or one of its drives to use as a backup target.

:::carousel
![The launcher](/pictures/blog/beta-5/launcher.png "Every panel, a click away.")
![The computers list](/pictures/blog/beta-5/computers.png "Every computer is paired to every other.")
![Connecting a computer](/pictures/blog/beta-5/pairing.png "Pick a computer on your network, and Paperboard sets it up.")
:::

Our first new panel under this revamp had to take advantage of that system, so today we're introducing...

## Drive

Drive is one place to view files across all your computers.

- **Preview any file:** Immediately view a PDF, video, image, code, or even a 3D model.
- **All your drives and folders:** Link a folder from any computer for it to show up in the sidebar. Storage devices from any computer appear automatically. Transfer files between them just by dragging.
- **View backups:** View and manage recent and older backups from every other panel.
- **Drop into Drive from Home:** A Home widget lets you drag and drop files directly from your desktop.

:::carousel
![Drive](/pictures/blog/beta-5/drive-files.png "Every computer's drives in one sidebar.")
![A file preview](/pictures/blog/beta-5/drive-preview.png "Preview a file, and see what it is and where it lives.")
![Copying to another computer](/pictures/blog/beta-5/drive-copy.png "Drag files onto another computer to copy them there.")
![Earlier versions](/pictures/blog/beta-5/drive-versions.png "Look through a folder as it was, and bring back what you need.")
![Drive on Home](/pictures/blog/beta-5/drive-home.png "Room on your disks, recent and starred files, and a drop tile, on Home.")
:::

This panel is young, and new features and improvements are on the way! Your feedback is valuable.

## Game Server, Bot Creator, and Blocks

Your existing panels have gotten substantial updates as well!

- **Game Server:** Valheim and Factorio are now supported! Additionally, Steam profile pictures now show up in the Players tab.
- **Bot Creator:** This panel now goes beyond Discord: you can create fully functional Telegram and Slack bots. I've also made the overview cleaner.
- **Blocks:** New schedule, data, and text blocks expand what Blocks can do even further. Templates have also been added for easier starting points.

:::carousel
![Valheim and Factorio](/pictures/blog/beta-5/gameserver-games.jpg "Two new games to choose from.")
![Choosing a platform](/pictures/blog/beta-5/botcreator-platforms.png "Make bots for Discord, Telegram and Slack.")
![Templates](/pictures/blog/beta-5/blocks-templates.png "Start a project from a template.")
:::

Maturing and maintaining panels is one of the best parts of developing Paperboard. I'm overjoyed that the app has all these wonderful, extensive tools!

## More updates to Paperboard

- **Endpoints:** Configure every URL Paperboard and its panels contact.
- **Paperboard folder:** Move the folder where Paperboard keeps its files, right from Settings.
- **Report an issue** more effectively, with a reporting button in the app.
- **Dropbox:** Dropbox is now an option when backing up.
- **Windows installer:** On Windows, an MSI installer is now available.

:::carousel
![Endpoints](/pictures/blog/beta-5/endpoints.png "Point any service Paperboard or a panel uses somewhere else.")
![Report an Issue](/pictures/blog/beta-5/report.png "Tell me what went wrong, right from Settings.")
![Backup locations](/pictures/blog/beta-5/backups.png "Back up to your computers, a drive, Google Drive or Dropbox.")
:::

I'm very excited to release this update, and thanks to [Rerro](https://github.com/rerrorate777) for his help on Steam profile pictures and the Windows MSI. There's so much new to explore, and...

I'd be lying if I said there weren't some more incredibly cool things on the roadmap coming soon. Only Claude *(and... quite a few more people)* knows what I mean by that. ;)

Paperboard should update automatically. Enjoy!

\- Pxl

*P.S. I've updated the [Game Server](/game-server/) and [landing](/) pages on the website. They're quite fun.*

---

This update has also contained various security and bug fixes. To submit bug reports, use Report an Issue in Settings, open an issue on the [GitHub](https://github.com/MileniumHQ/Paperboard/issues), or join the [Discord](https://discord.gg/DdnpP3pPfT).
