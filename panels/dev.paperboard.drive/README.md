# Drive

All your files in one place, on your own computers, and open from anywhere.

- **Drop files in** - Drag files onto Drive, or press Upload. Big files are fine.
- **Plug in a drive** - USB drives and SD cards show up in the sidebar as soon as they're plugged in. Eject them from Drive when you're done.
- **Link your folders** - Bring folders like Pictures or Documents into Drive. Their files stay right where they are.
- **See what's there** - Photos, films, PDFs, documents and more show as pictures, and open in a preview.
- **All your photos** - Photos from every computer are on one timeline, by the day they were taken. Collections gathers them into albums, trips, places and more. Search them by date or place, like “Paris last summer”. Turn on People & Pets to name who's in them, and to find a photo by what it shows, like “dog on a beach”.
- **Every computer** - The drives, disks and linked folders of all your computers are in one sidebar. Drag files onto one to copy them there.
- **Keep it tidy** - Make folders, rename, and drag, cut, copy and paste files, from one computer to another too. Undo takes the last thing back.
- **Find anything** - Search every computer's drives and folders at once, or look through what you opened lately.
- **Trash** - What you delete waits for 30 days, and goes back where it was whenever you want it.
- **Earlier versions** - Back a folder up on a schedule, to another computer or the cloud, then look through it as it was and bring back what you need.
- **Your backups** - What your panels back up is in the sidebar too. Drag a backup out for a copy, or restore it from there.
- **Automate it** - Flows in the Blocks panel can find, read, write, move, delete and back up files in Drive's own folder.

Nothing is copied unless you copy it. Drive's own files live in its folder in the Paperboard data folder (`files/dev.paperboard.drive/files`). A plugged-in drive's files stay on the drive, and a linked folder's files stay in the folder. A linked folder that holds Paperboard's data folder (a home folder) shows it as Paperboard Data, which nothing in Drive opens, changes or takes along. Which folders are linked is kept in `files/dev.paperboard.drive/places.json`, and which are backed up in `protected.json` beside it. What you delete waits in a hidden `.paperboard-trash` folder at the top of the drive, disk or linked folder it was in.

Photos looks through the drive, the disks and the linked folders for JPEG, PNG, WebP and HEIC photos when it's opened. What it found, the small pictures it drew and the albums are kept in `files/dev.paperboard.drive` (`photos.json`, `photo-tiles`, `albums.json` and `album-photos.json`), each computer keeping its own photos'.

Finding people, pets and what photos show is off until it's turned on, for every computer at once. Each computer with photos then downloads [SigLIP 2](https://huggingface.co/google/siglip2-base-patch32-256) (Apache-2.0) as three packages, to search by description, and [YuNet](https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet) (MIT), [SFace](https://github.com/opencv/opencv_zoo/tree/main/models/face_recognition_sface) (Apache-2.0), [YOLOX](https://github.com/Megvii-BaseDetection/YOLOX) (Apache-2.0) and [pet-recognition-small](https://huggingface.co/open-noodle/pet-recognition-small) (Apache-2.0, made from DINOv2), to find faces and pets and tell them apart. It keeps the numbers each model made of each photo in `photo-descriptions` and `photo-faces`, the names in `people.json`, and who a photo doesn't show in `not-people.json`; `recognition.json` says whether it's on. A search is turned into numbers of the same kind on each computer, and the photos with the nearest ones are found. Turning it off deletes all of that. The models run in [ONNX Runtime](https://onnxruntime.ai)'s WebAssembly (MIT) on one thread.

Photos are drawn with [Photon](https://github.com/silvia-odwyer/photon) (Apache-2.0) and [libheif](https://github.com/strukturag/libheif) (LGPL-3.0), whose WebAssembly is built beside the service as files of its own, with libheif's license.

Where a photo was taken is named from [GeoNames](https://www.geonames.org)' cities (CC BY 4.0), kept beside the service, so no coordinates leave the computer.
