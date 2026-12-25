# BIOTENSOR Vision Forge User Manual

Task code: BT-06.04.04 · Language: English (Thai edition: [USER_MANUAL_TH.md](USER_MANUAL_TH.md))
Applies to Vision Forge 0.1.x for Windows

> This manual explains how to use the app's screens. For installation, hardware specifications and troubleshooting, see the separate documents:
> [QUICK_START.md](QUICK_START.md) · [INSTALLATION_MANUAL.md](INSTALLATION_MANUAL.md) · [HARDWARE_REQUIREMENTS.md](HARDWARE_REQUIREMENTS.md) · [TROUBLESHOOTING.md](TROUBLESHOOTING.md) · [FAQ.md](FAQ.md)
>
> Menu and button names in this manual match the screen when the language is set to "English". Project and Class names used as examples are **sample data**, not customer data.

## Contents

1. [Introduction and what stays on your computer](#1-introduction-and-what-stays-on-your-computer)
2. [Screen layout](#2-screen-layout)
3. [License and sign-in](#3-license-and-sign-in)
4. [Projects](#4-projects)
5. [Dataset](#5-dataset)
6. [Annotation](#6-annotation)
7. [Auto Label and Smart Select](#7-auto-label-and-smart-select)
8. [Training](#8-training)
9. [Evaluation](#9-evaluation)
10. [Model tests (image, video, live camera, speed)](#10-model-tests-image-video-live-camera-speed)
11. [Model Export](#11-model-export)
12. [Workflow Designer](#12-workflow-designer)
13. [Hardware page](#13-hardware-page)
14. [Settings, logs and updates](#14-settings-logs-and-updates)
15. [Keyboard shortcuts](#15-keyboard-shortcuts)
16. [Glossary](#16-glossary)

---

## 1. Introduction and what stays on your computer

Vision Forge is a Windows app for building vision AI models on your own computer, end to end:

**Import pictures → Annotate → Train → Evaluate → Export → use in a Workflow**

It supports three task types:

| Task type | What it does | Models offered |
|---|---|---|
| Classification | Sorts each whole image into a category, such as normal / defective | MobileNetV3 Large, ResNet-18 |
| Object Detection | Finds objects in the image with bounding boxes and counts them | Faster R-CNN MobileNetV3 |
| Instance Segmentation | Outlines each object along its actual shape to measure area or size | Mask R-CNN MobileNetV3 |

The task types you can use depend on your License (see section 3).

### Parts of the app

- **Desktop app**: the screens you work in
- **Engine Host**: a local helper that manages Projects, the License and background jobs
- **AI Engine** (PyTorch): used for Training, Export and model testing. It is installed once from the Home page (see section 2.4 and [INSTALLATION_MANUAL.md](INSTALLATION_MANUAL.md))

### What stays on your computer (privacy)

| Data | Where it is | Does it leave the computer? |
|---|---|---|
| Images, annotations, training results, exported models | The Project folder you choose | Not uploaded to the Cloud |
| Backup / exported Project (.zip) | The location you choose in the Windows dialog | Only where you put it |
| Camera frames during the live camera test | Processed locally, not saved in the Project | No |
| Auto Label, Smart Select, Workflow | Processed entirely on this computer | No |
| App settings | `%APPDATA%\BIOTENSOR Vision Forge\settings.json` | No |
| System logs | `%APPDATA%\BIOTENSOR Vision Forge\logs\`, kept 14 days | No, unless you export them yourself |
| Recent Projects list | An app file in AppData (path, name, task type, time opened only) | No |

The app uses the internet only for:

- Signing in and License checks with the BIOTENSOR License Server (no Dataset, images or paths are sent)
- Update checks (only requests for `forge-update.json` and the installer from GitHub Releases; no Project data)
- Downloading PyTorch and pretrained weights from download.pytorch.org when you install the AI Engine, or when you press **Download the pretrained weights again** on the Training page

---

## 2. Screen layout

### 2.1 Left menu

| Group | Menu | Purpose |
|---|---|---|
| (main) | **Home** | Create / open Projects, Recent Projects, Your License, System status |
| | **Project Settings** | Name, task type, details and backup of the open Project |
| Workflow steps | **Dataset** | Import images and video, check quality and split the data |
| | **Annotation** | Label images by hand and with AI assistance |
| | **Training** | Train models |
| | **Evaluation** | Measure the model on the test set |
| | **Workflow** | Design the processing steps by drag and drop |
| | **Export** | Export models for Vision Runtime and test them |
| System | **Hardware** | Check this computer before training |
| | **Settings** | License, application settings and system logs |

The header and window title show the open Project's name. With no Project open, the header shows "No Project open"; a Project opened read-only shows a "Read-only" badge.

### 2.2 Home page

The Home page has these cards:

- **Get started**: "New Project", "Open Project" and "Import Project (.zip)" buttons
- **Open Project**: name, task type, path, plus "Go to Dataset" and "Close Project"
- **Recent Projects** (section 4.3)
- **Workflow steps**: shortcuts to Dataset → Annotation → Training → Evaluation → Workflow → Export, each marked "Ready" / "Not ready"
- **Your License**: edition, status, expiry date and the capabilities marked "(included)" / "(not included)". If something is not included, a "Need more features · Contact Sales" button appears
- **System status**: Engine Host, AI Engine (Train / Export), the "Check Hardware" link, running jobs and app version (updates are in **Settings** → **Updates**)

### 2.3 Status bar

| Item | Meaning |
|---|---|
| AI Engine: Connected / Not connected / Not responding | Connection to the Engine Host |
| License | Current License state (for example Active, Expired) |
| Auto Save · last HH:MM:SS | When a change was last saved to the Project |
| Background jobs | Number of running jobs; click for the list |
| Notifications (n) | Number of unread notifications; click for the list |

### 2.4 Background jobs

Long tasks run in the background, so you can move to other pages. They include: image import, training, model export, model test, model video test, model speed test, Auto Label, workflow run / preview, backup, Project import, AI Engine installation, hardware benchmark, image quality check and dataset export.

1. Click **Background jobs** in the status bar.
2. See each job's type, status (Running / Completed / Failed / Canceled), start time and % progress.
3. To stop a running job, click **Cancel**.
4. Press Esc to close the list.

The list keeps the latest 50 finished jobs and is cleared when the app closes.

### 2.5 Notifications

- When a background job finishes, fails or is canceled, or the License needs attention (for example about to expire, connection needed, expired), a toast appears at the bottom right for about 6 seconds.
- Notifications tell you where to look, for example "See the results on the Evaluation page".
- If the app window is not in front, a Windows notification is shown too (you can turn this off in Settings).
- Click **Notifications (n)** to see the list, dismiss items one by one, or click **Clear all**. Press Esc to close.
- Up to 100 items are kept for this session only; nothing is written to disk.

---

## 3. License and sign-in

### 3.1 First activation

An internet connection is needed only the first time; after that the app works offline.

1. Open the app. The **Activate Vision Forge on this computer** screen appears.
2. Enter the **Email** and **Password** of your BIOTENSOR account and click **Sign in**.
   - No account yet: click **Create account** · Forgot your password: click **Forgot password** (opens the BIOTENSOR website)
   - Your email must be verified before you can sign in.
3. Under **Choose a License to activate on this computer**, select a License and click **Activate on this computer**.
4. If you have no License, click **Start Vision Forge Lite trial** (the trial length is set by the License Server and starts at first activation; one trial per organization). After activation, the actual expiry date and the days left are shown on Home under **Your License** and in **Settings → License**.
5. To buy or add capabilities, click **Contact Sales**.

Your password is never written to a file or log.

### 3.2 License states

| State | What happens | What to do |
|---|---|---|
| Active | Works online and offline; the app checks with the server once a month when connected | - |
| Connection needed | A bar says "Connect to the internet within N days"; you can keep working | Connect to the internet |
| Expired (read-only) | Projects and exported files open read-only; you cannot Train, Export or create Projects | Renew, or click **Renew / Contact Sales**, then click **Check again** |
| Suspended | This computer can no longer use this License | Contact your organization's account administrator, or sign in to choose another License |
| Invalid License data | License data on this computer is damaged or modified | Sign in and activate again |
| System clock incorrect | The system clock was set back | Set the correct date and time, connect, then click **Check again** |
| Device verification needed | The computer's hardware has changed | Connect to the internet and click **Check again** |

When 14 days or fewer remain, the Home page warns "Your License expires in N days".

### 3.3 Viewing the License and transferring to another computer

**Settings** → **License** card shows Status, Edition, License expires, Offline use until, Next check and AI Nodes in Workflow.

- **Check License now**: checks with the server immediately (internet required)
- **Transfer (deactivate on this computer)**
  1. Click the button and read the warning.
  2. Click **Confirm transfer** (internet required).
  3. Vision Forge stops working on this computer until it is activated again, and the License becomes free for another computer. **Projects on this computer are not deleted.**

### 3.4 Capabilities that depend on the License

The app decides from the list of capabilities in your License, not from the edition name. See yours on the Home page under **Your License**. This manual says "requires a License that includes …" for the following:

| Capability (screen name) | Used in |
|---|---|
| Classification / Object Detection / Segmentation | Creating Projects and training by task type |
| Dataset quality check, Dataset Versioning | Dataset page |
| AI-Assisted Annotation | Auto Label and Smart Select |
| Advanced Mode | Advanced training settings |
| Training Queue | Training queue |
| Model comparison, Live camera test, PDF report | Evaluation / Export |
| ONNX, TensorRT, OpenVINO, TFLite, Quantization, Hailo | Shown in the License list, but these formats are in development (section 11) |
| AI Nodes in Workflow | Maximum AI Nodes per workflow (Vision Forge Lite: up to 2, Input / Output not counted) |

For pricing and edition details: **Contact Sales**.

---

## 4. Projects

A Project is one folder on your computer that holds all images, annotations, training results and models (`project.db` plus the `images/`, `masks/`, `runs/` and `exports/` folders). One Project is open at a time.

### 4.1 Create a Project

1. Home → click **New Project**.
2. Enter the **Project name** (also used as the folder name; up to 80 characters; not `< > : " / \ | ? *`; must not end with a period or be a name Windows reserves).
3. Choose the **Task type**. Types not in your License are marked "Not included in your License" and cannot be chosen.
4. **Location** defaults to `Documents\BIOTENSOR Projects`, or click **Choose folder…**.
5. Check "Will be created at …" and click **Create Project**. The Project opens straight away.

Requirements: at least 200 MB of free space, and a location that is not nested too deeply (if it is, pick a folder closer to the drive root or use a shorter name). An existing folder with the same name is never overwritten.

### 4.2 Open / close a Project

1. Home → click **Open Project**.
2. Choose the Project folder (the folder that contains `project.db`).
3. Close it with **Close Project** on the Open Project card.

A Project opens **read-only** (view but not edit) when:

- The License has expired
- The Project was created by a newer version of Vision Forge (update the app to edit it)
- The folder is not writable, for example a read-only drive

Only one app can edit a Project at a time. If it is open in another window or on another computer (shared folder), the app asks you to close it there first.

### 4.3 Recent Projects

- The Home page lists Projects created or opened on this computer, newest first, up to 10, with name, task type, path and last-opened time.
- Click **Open** to open with one click. The open Project is marked **Open**.
- If a folder was moved or deleted it shows **Folder not found**; click **Remove from list** (removes the entry only, never the folder).

### 4.4 Project Settings

Menu **Project Settings**

1. **Name and task type**
   - **Project name** changes only the name shown in the app; the folder keeps its name.
   - **Task type** can change only while the Project has no annotations and no training results.
   - Click **Save** or **Discard changes**.
2. **Project details** shows location, size on disk, number of images / annotations / Classes / training runs / models, created, last modified, created with Vision Forge, file format version (schema) and last backup.

### 4.5 Backup / Export Project

1. Menu **Project Settings** → **Backup / Export Project** card.
2. Click **Back up now** and choose a destination folder.
3. Wait for "Backup complete and verified". The file is `<Project name>-backup-YYYYMMDD-HHMMSS.zip`.

- The .zip contains the database, images, training results and exported models. It can be made while the Project is open and is checked after writing.
- Works even when the Project is read-only or the License has expired.
- If another job is changing files (image import, training, export), wait for it to finish first.
- If space runs out or you cancel, no partial file is left.
- Scheduled automatic backups are not available.

### 4.6 Import a Project (restore / move to another computer)

1. Home → click **Import Project (.zip)**.
2. Choose a .zip made in section 4.5.
3. Choose a destination folder.
4. The app checks every file before writing, extracts it and opens the new Project.

If the folder name already exists, the app names it `name (2)`, `name (3)` and so on, never overwriting. Files that are not Vision Forge backups are rejected and no folder is created.

### 4.7 Auto Save and recovery after an abnormal close

- **There is no Save button.** Every change (Classes, labels, removed images, training results) is saved to the Project immediately. The status bar shows "Auto Save · last …".
- Forms that affect the whole Project (name, task type) still need **Save**.
- If the app closed abnormally (for example a power cut), the next time you open the Project the Home page says "The app did not close normally last time. All saved data is intact." and lists:
  - Unfinished training runs marked as interrupted (they can be resumed, see section 8.5)
  - The number of incomplete files removed

### 4.8 Upgrading Projects from an older version

When you open a Project made by an older Vision Forge that uses a different data format, the app:

1. Writes a copy `project.db.schema-v<N>.bak` in the Project folder first
2. Runs all upgrade steps in one transaction; if this fails or power is lost, the Project stays as it was (BT-ENG-2015)

If there is not enough disk space, the upgrade does not start (BT-ENG-2004). Projects opened read-only are not upgraded. An upgraded Project opens read-only in the older app, and Home offers **Go back to the pre-upgrade copy**, which restores `project.db.schema-v<N>.bak` and keeps the current database as `project.db.before-rollback-<time>.bak` (BT-ENG-2016 = no usable copy).

---

## 5. Dataset

Open a Project, then go to **Dataset**.

### 5.1 Import images

1. Click **Import images** (pick files) or **Import folder** (includes subfolders).
2. While importing you see "Importing x / y images"; you can click **Stop**.
3. When done, the app reports how many were added and how many were skipped:
   - **duplicates** (byte-identical files)
   - **damaged files** (unreadable, over 200 MB or over 100 megapixels)
   - **non-image files**

Supported types: JPG, JPEG, PNG, BMP, WEBP, TIF, TIFF (TIFF images are displayed as thumbnails). Pictures are copied into the Project; your original files are not changed.

### 5.2 Import video

**Dataset tools** card → **Import video**

1. Set **One frame every (seconds)** and **At most per video (frames)**.
2. Click **Choose video…** (.mp4, .avi, .mov, .mkv, .wmv, .m4v, .webm).
3. Frames of one video form one session; a session split never puts them in different sets.

### 5.3 Import existing annotations

**Dataset tools** card → **Import existing annotations**

1. Choose the **Format** (choices depend on the Project's task type):

   | Format | Task type |
   |---|---|
   | Folder / Class (ImageFolder) | Classification |
   | YOLO (.txt) | Object Detection, Instance Segmentation |
   | COCO (.json) | Object Detection, Instance Segmentation |
   | Pascal VOC (.xml) | Object Detection |

2. Click **Choose folder…** (or **Choose .json…** for COCO).
3. Imported shapes appear as "To review (model / imported)" on the Annotation page for Detection / Segmentation (see section 6.4).

### 5.4 Manage Classes

1. Type in the "New Class name, e.g. Normal" box and click **Add Class**.
2. Click **Edit** to rename, then **Save**.
3. Click **Delete** to delete a Class. **Labels of that Class are removed too** (the images stay). The app asks you to confirm.

Classes 1–9 in order are used by the 1–9 shortcut keys.

### 5.5 Statistics and labelling on the Dataset page (Classification)

- The top shows **Images / Labeled / Unlabeled** and counts per Class; click to filter the view.
- For Classification Projects you can label many images at once:
  1. Click to select · Shift+click to select a range · Ctrl+A to select the page
  2. Press 1–9 to label by Class · 0 to clear the label
  3. **Remove from Dataset** (Delete) removes images from the Project without deleting your original files
  4. **Clear selection** (Esc)
- **Undo** / **Redo** (Ctrl+Z / Ctrl+Y) cover labelling, Class edits and image removal (the tooltip says what will be undone).

> Note: for Object Detection / Instance Segmentation Projects, the Dataset page shows a message that only Classification can be labelled and trained. This refers only to grid labelling (1–9) on the Dataset page. Draw boxes / polygons / masks on the **Annotation** page (section 6.2), which supports both task types.

### 5.6 Image quality check

**Dataset tools** card → **Image quality**

1. Click **Check image quality** (runs in the background).
2. See counts of problem images: Blurry, Too dark, Too bright, Low contrast, Too small, Unreadable, and **Near-duplicates** (number of groups).
3. "Last checked" shows when the check last ran.

### 5.7 Class balance and data leakage

- **Largest / smallest class ratio**: if the Classes are imbalanced, the app suggests adding pictures to the small Classes or checking per-class results after training.
- **Data leakage** counts groups of near-identical / same-video pictures split across sets, both by image and by session. Run **Check image quality** first.
- The top line shows the images, those labeled (or with objects drawn), those without, and the Train / Val / Test a version saved now would get. Press **Recount** after labeling or drawing more.
- Detection / Segmentation Projects count **objects drawn per Class** (images in brackets), boxes / polygons / masks, box sizes (min / median / max), and warn about annotations to fix before training: too small, outside the image, polygon with no area, mask file missing, or almost fully overlapping in the same Class. Unchecked model suggestions and rejected shapes are not counted.

### 5.8 Data split and Dataset versions

- Training splits the labelled images into Train / Validation / Test = 70 / 15 / 15, stratified by Class with a fixed seed (shown on the Training page). The Test set is never used to train or pick the model.
- The **Dataset versions** card saves a snapshot of the Dataset:
  1. Enter a **Version name**, e.g. v1.
  2. Choose **Split by**: **By session (no leakage)** or **By image**.
  3. Click **Save version**.
  4. The table shows name, images, split and the number of training runs that used it.
- A version keeps its images, annotations and split as they were when saved; later edits do not change it (masks are copied with the version).
- **Export current dataset…**, or **Export…** on a version, copies the images to a folder you choose, without touching the Project's images or annotations:
  - Classification: `<set>/<Class>/<image>` with `labels.csv` and `dataset.json`
  - Detection / Segmentation: COCO, i.e. `images/<set>/` and `annotations/instances_<set>.json` (boxes in pixels, polygons, masks as RLE), Classes in the Project's order, with `dataset.json` saying what was left out (unchecked, rejected or missing files)
  - The current dataset exports as set `all`; a version exports its own sets
- The Training page has **Data to train on**: the current annotations or a saved version (its images, annotations and split, so results stay comparable).

---

## 6. Annotation

The **Annotation** page works differently by task type. Add Classes on the Dataset page first.

### 6.1 Classification: one image at a time

1. Tick **Show unlabeled images only** to work on the remaining images.
2. Press 1–9 (or click a Class button) to set the image's Class · press 0 or **Clear label** to clear it.
3. Use **Previous** / **Next** or ← / → to move between images.
4. When finished, "All images are labeled" appears.

### 6.2 Object Detection / Instance Segmentation: drawing tools

| Tool | Key | Available for |
|---|---|---|
| Select | V | All: select a shape to change its Class or delete it |
| Box | B | All: drag a rectangle |
| Polygon | P | Segmentation: click to add points; double-click or Enter closes the shape; Esc cancels |
| Smart Select | M | Segmentation, and requires a License that includes AI-Assisted Annotation (section 7.2) |
| Brush | R | Segmentation: paint a mask; set the **Size** |
| Eraser | E | Segmentation: erase part of a mask |

Steps:

1. Choose a Class (Class button or keys 1–9). If a shape is selected, pressing 1–9 changes that shape's Class.
2. Choose a tool and draw on the image.
3. Select a shape and press Delete to remove it.
4. When you change picture and see **Loading the picture…** over it, wait a moment before drawing (nothing can be drawn yet) · a box, brush or eraser stroke you were still dragging when you changed picture is cancelled; it goes onto no picture and the editor says so
4.1 Brush / eraser: a stroke is saved when you let go of the mouse · choosing another tool with a key while dragging still finishes the stroke as a brush / eraser stroke · Ctrl+Z / Ctrl+Y / Ctrl+V / Delete do nothing until you let go of the mouse
5. Zoom with + / − or **Fit** (shows the whole picture below the toolbar and above the status bar, and keeps doing so when the window is resized or the picture changes, until you zoom by hand).
6. **Copy from previous image** helps when consecutive images are similar (for example video frames). Ctrl+C / Ctrl+V copies the selected shape (all shapes on the image if none is selected).
7. The **Show** filter: All images / Without shapes / With shapes / To review (model / imported).

Changes save automatically; the corner shows "Saved / Saving… / Unsaved".

### 6.3 Undo / Redo

- Annotation page: **Undo** / **Redo** buttons or Ctrl+Z / Ctrl+Y (or Ctrl+Shift+Z).
- Dataset page: up to 100 steps per Project; history is cleared when the Project closes.
- Undo is not available in read-only Projects.

### 6.4 Review and annotation quality check

Shapes from a model (Auto Label) or from an import are marked "from model" / "imported" and wait for your review.

1. Choose the **To review (model / imported)** filter.
2. Select a shape and click **Accept** or **Reject**, or click **Accept all on this image (n)**.
3. Click **Check annotation quality** to find: Very small shapes, Outside the image, Near-duplicate shapes, Images without shapes (or "No issues found").

---

## 7. Auto Label and Smart Select

Both require a License that includes **AI-Assisted Annotation** (the screen says it is in Vision Forge Professional) and run on this computer only.

### 7.1 Auto Label

You need at least one model of this Project that has been trained and exported.

1. **Annotation** page → **AI-assisted labelling (Auto Label)** card.
2. Choose the **Model**.
3. Set the **Confidence threshold**. Higher = only confident suggestions (fewer, more precise) · lower = more suggestions to review.
4. Click **Label the unlabelled pictures** (you can **Cancel**; nothing is saved if cancelled).
5. Results are saved as model suggestions waiting for review. Manual work is never replaced.
6. Handle suggestions with **Accept all**, **Reject all** (not used for training), **Remove unreviewed suggestions**, or one by one as in section 6.4.

#### Ready-made AI (COCO) for Detection Projects, no training

Works right away when the objects are among the 80 everyday kinds the COCO dataset knows, e.g. person, car, truck, bus, motorcycle, bicycle, dog, cat, bottle, chair.

1. Name the Class after the object, in English (car, cars, Car all work) or common Thai words · a Class named vehicle collects car, truck, bus and motorcycle.
2. The card shows which Class matches which object. Click **Box the unlabelled pictures**.
3. The first time, the app downloads a model of about 78 MB from download.pytorch.org and checks its SHA-256 before use (the model only; your pictures never leave this computer). Later runs do not download again.
4. Results are suggestions waiting for review, as in steps 5–6 above.

For special objects (such as defects) use **Learn and suggest** instead. When the Project's model finds nothing yet, the card says to label more (for Detection at least 20–50 pictures per Class) or lower the confidence threshold.

Credit: Faster R-CNN MobileNetV3 model from torchvision (BSD-3-Clause), trained on the COCO dataset © COCO Consortium (CC BY 4.0) · computers without internet (installed from an Offline Pack) cannot use this part yet.

### 7.2 Smart Select for Segmentation

1. Choose the **Smart Select (M)** tool.
2. Drag a box around one object; the app cuts it out as a mask.
3. Click inside the box to add to the object · Alt+click or Shift+click to mark background.

It works best when the object's colour or brightness differs from the background; objects that blend in may need several clicks.

---

## 8. Training

### 8.1 Before you start

- The AI Engine is installed (Home → System status → **Install AI Engine**). If not, the Training page says "AI Engine is not ready on this computer".
- At least 2 Classes are labelled, and every Class has at least 3 labelled images.
- Any image import has finished.
- Your License includes the Project's task type.
- If a pretrained weights file is missing or damaged, the Training page shows a card with the file name, size and download source. Press **Download the pretrained weights again** to fetch only the files that need it (the app never downloads on its own). A file is used only after it passes the SHA-256 check; files that are fine are not rewritten. You can **Cancel** during the download, and a dropped connection leaves no partial file.

### 8.2 Training settings (Beginner)

1. **Training** → **Training settings** card. Check the **Device:** the app found (GPU or CPU).
2. Choose the **Model** (the list depends on the task type; see the table in section 1).
3. Choose the **Training length**: **Fast** (10 epochs) / **Standard** (20 epochs, recommended) / **Thorough** (40 epochs). All stop early when no longer improving (Early Stopping).
4. Batch size, Learning rate and image size are set automatically for this computer.
5. Click **Start Training**.

### 8.3 Advanced Mode

Requires a License that includes **Advanced Mode**. Open the **Advanced Mode** section and set:

- Epochs (1–300), Batch size (1–512), Image size (px) (64–1024), Learning rate
- **Device**: Automatic / GPU / CPU
- **Optimizer**: AdamW or SGD (momentum)
- **Data Augmentation**: Horizontal flip, Vertical flip, Small rotation, Scale / crop, Brightness and colour

### 8.4 During training

- The screen shows progress, the latest epoch, approximate time left, resource use (CPU / GPU / RAM / VRAM) and charts of Loss, Accuracy (Classification), mAP and Precision / Recall / F1 (Validation) depending on the task type.
- The model from the best epoch is always kept.
- Click **Stop Training (keep the best model; you can resume later)** to stop.
- If training stops early, it says "Stopped early at Epoch N because Validation results stopped improving".
- When done, click **View results (Evaluation)**.

### 8.5 Resume and queue

- Runs stopped by you or interrupted because the app closed during training are listed under **Resume a stopped run**. Click **Resume** to continue from the last saved epoch.
- **Queue** (requires a License that includes Training Queue): while a run is training, click **Add to queue (run after this one)**. Queued runs start automatically when the current run ends. Click **Remove** to take one out.

### 8.6 GPU / CPU and running out of memory

- If no usable NVIDIA GPU is found, the CPU is used automatically (slower).
- If GPU memory or RAM runs out during training, the app reduces the batch size automatically and continues, showing "Not enough memory (GPU or RAM), Batch size reduced automatically".
- If it still does not fit, training stops with an error code; see [TROUBLESHOOTING.md](TROUBLESHOOTING.md).

---

## 9. Evaluation

**Evaluation** shows the results of the selected **Training run**, measured on Test images that were not used to train or pick the model. The number of Test images is always shown; if the Test set is small, the app warns that the numbers may be far off.

### 9.1 Metrics

| Task type | What is shown |
|---|---|
| Classification | Accuracy, Precision / Recall / F1 (mean), **Results per Class**, **Confusion Matrix** (rows = actual Class, columns = predicted Class) |
| Detection / Segmentation | mAP@0.5, mAP@0.5:0.95, Results per Class, Precision / Recall / F1 at the given confidence and IoU ≥ 0.5, mean IoU of correct detections (box or mask) · a Detection **Confusion Matrix**: rows = actual Class + a **Background** row (an object predicted where there is none), columns = predicted Class + a **Missed** column (objects not found); counts results with confidence ≥ 0.50 overlapping an object with IoU ≥ 0.5, same-Class matches first, then across Classes, each result / object used once · Segmentation also shows **Dice** (pixel overlap of predicted and true masks over the whole Test set, missed and extra objects included), overall and per Class ("—" = the Class has no predicted or true pixels) · runs trained before this version have no Dice / Detection matrix (train again to see them) |

### 9.2 Curves and analysis

- **Precision-Recall and F1-Confidence curves**, with the best F1 and the confidence that makes a good starting threshold
- **Test images the model got wrong (false positives / negatives)**, with actual / predicted Class and confidence
- **Training curves (Train / Validation)**
- **Signs of overfitting**: shown when Train results are well above Validation, or Validation falls after the best epoch, with suggestions

### 9.3 Model comparison and model versions

- **Compare models (Test set)** requires a License that includes **Model comparison**. A table compares several runs (architecture, image size, metrics); bold = best in the row. Most comparable when runs share the same Test set.
- **Model versions**: every training run keeps its model as a new version; nothing is overwritten. SHA-256 proves the model file is unchanged.

### 9.4 PDF report

Requires a License that includes **PDF report**.

1. Select a training run.
2. Click **Export PDF report**.
3. Choose where to save it. The app shows "Report saved: …".

The **Export this model** button takes you to the Export page.

> Accuracy depends on your data. Measure with real data from the site before using a model.

---

## 10. Model tests (image, video, live camera, speed)

Tests are on the **Export** page under **Exported files**. They use an exported model (section 11) and need the AI Engine.

### 10.1 Test with an image

1. On the model you want, click **Test with an image** and choose a picture.
2. Classification shows the top 3 Classes. Detection / Segmentation shows objects with confidence ≥ 50% (otherwise "No objects found at confidence ≥ 50%").

### 10.2 Test with a video

1. Set **Frames**.
2. Click **Test with a video** and choose a file.
3. The result is drawn on the video while it plays (the latest tested frame at that moment). A video the app cannot play itself (e.g. AVI, MKV) is shown as its tested frames one by one with their result, with Play / Pause / Previous / Next frame.
4. Detection shows boxes · Segmentation shows each object's mask as the model predicted it (the first 10 objects of a frame, one colour each, the box in the same colour) on the frame, in place.

### 10.3 Live camera test

Requires a License that includes **Live camera test**.

1. **Live camera test** card → choose the **Model**.
2. Click **Start camera** (Windows must allow apps to use the camera: Settings > Privacy > Camera).
3. Click **Capture and test**, or turn on **Repeat every 3 s**. The result is drawn on the captured frame (a Segmentation model also shows each object's mask).
4. Click **Stop camera** when finished.

Camera frames are processed on this computer only and are not saved in the Project. If the camera is disconnected or taken by another program, the app asks you to check it and press **Start camera** again; earlier results are kept.

### 10.4 Measure inference speed

1. Choose the **Device to measure**: GPU if present / CPU.
2. Click **Measure inference speed**.
3. Results: mean time (ms/image), p95, approximate FPS, input size and number of runs.

---

## 11. Model Export

Requires a License that includes model Export, and the Project must not be read-only.

1. **Export** → **Trained models** table (model, architecture, test result).
2. Click **Export (Native)** on the model you want.
3. The app exports the model, reloads it and compares outputs before / after export, then shows "Export finished: … (before / after Export check: passed)".
4. The files appear under **Exported files**. Click **Open folder** to see them (`exports/<name>/` in the Project: `model.safetensors`, `native.json`, `export_report.json`).

> **Note (this version):** Vision Forge exports only the **BIOTENSOR Native** format (PyTorch safetensors + native.json), with the before / after consistency check, prepared for Vision Runtime.
>
> The following are **in development (coming later)** and are not in this version of the app: ONNX, OpenVINO, TensorRT, TFLite, the deployment package (.btpkg), Quantization and Hailo. They may appear in the "Your License" card, but there are no buttons for them yet.

---

## 12. Workflow Designer

Requires a License that includes the Workflow Designer. Everything runs on this computer.

### 12.1 Nodes

| Node | Role | Settings |
|---|---|---|
| Input · Images | Image source | **Images from**: Project images / A folder (chosen when running) |
| Model · AI Node | Runs a model | **Exported model**, **Minimum confidence**, **Only Classes** (comma separated, empty = all), **Crop each object for the next node** (Detection / Segmentation models only) |
| Output · Save results | Saves results | **File format**: CSV / JSON, **Label (optional)** |

**AI Node count:** Input and Output are not counted as AI nodes. A Vision Forge Lite License allows up to **2 AI nodes per workflow**. Above that, the screen says "Your License allows 2 AI nodes per workflow (this one has n). Remove a Model or upgrade." and the workflow cannot run.

### 12.2 Build a workflow

1. **Workflow** → **Workflow parts**: drag a part onto the canvas or click it.
2. Connect nodes: click the ● on the right of a node, then the left dot of another node.
3. Select a node to set it up under **Node settings**. Use **Remove this node** or **Remove connection** as needed.
4. The app checks the workflow as you go, for example: Add one Input, Add at least one Output, Add at least one Model, A node takes one incoming connection, The workflow cannot loop back.
5. Enter a **Workflow name** and click **Save** or **Save as new version** (versioning depends on the License).
6. Saved workflows appear under **Saved workflows** with their number of versions.

### 12.3 Preview and run

1. **Try on this image**: pick a Dataset image to preview the result immediately.
2. Under **Test and run**, click **Run on Project images** or **Run on a folder…**.
3. Turn on **Debug (keep per-node results)** to see In / Out / Errors for each node (depends on the License).
4. When done it shows "Processed n images · saved in …" (the `workflows/runs/` folder of the Project).

**Quantitative results** per Class: Count, Images, Area min / mean / max (px), Mean confidence, and a **Per image** table (objects, area in px and %). Area comes from the mask for Segmentation models, otherwise from the box. Images with no result count as 0, and a `<output>-summary.csv` summary file is written.

Read-only Projects cannot save workflows.

---

## 13. Hardware page

**Hardware** checks this computer only; nothing is sent anywhere. For recommended specifications see [HARDWARE_REQUIREMENTS.md](HARDWARE_REQUIREMENTS.md).

1. **This computer** card: CPU, RAM (and free RAM), GPU / VRAM, CUDA, driver, disk space. Click **Check again** to refresh.
2. Warnings, for example: GPU too old (needs compute capability 7.5 or newer), old driver, CPU build of the AI Engine, RAM / VRAM / disk below the recommendation.
3. **Recommended Training settings** card: device, batch size, image size, model.
4. **Run benchmark** measures training and inference speed with random pictures (about 30 seconds; needs the AI Engine). It reports training speed (images/s), peak GPU memory and the **Approximate training time** for a number of images.
5. **Save report (.txt)** saves the compatibility report where you choose.

---

## 14. Settings, logs and updates

### 14.1 Application Settings

**Settings** → **Application Settings** (changes apply immediately, are remembered across restarts and stay on this computer)

- **Theme**: Dark / Light / Use Windows setting
- **Language**: ภาษาไทย / English
- **Default folder for new Projects**: **Change folder…** or **Use default (Documents)**
- **Notifications**: turn Windows notifications on or off for jobs that finish while the app is in the background

### 14.2 System Logs

Logs are kept on this computer for 14 days and contain no passwords, tokens or email addresses.

1. **Settings** → **System Logs**
2. **Show recent entries** (up to 200 lines) / **Reload**
3. **Open Log folder**
4. **Export Log for support…**: choose where to save a .txt file, then send it to support yourself (nothing is sent automatically)

### 14.3 Install the AI Engine

Home → **System status** → **Install AI Engine**. The app picks the NVIDIA GPU build (about 2.5 GB download) or the CPU build (about 300 MB) for your computer, shows each step and the MB downloaded, and can be **Cancel**led. Details: [INSTALLATION_MANUAL.md](INSTALLATION_MANUAL.md).

### 14.4 Updating the app

**Settings** → **Updates** panel (the app checks by itself 30 s after start and once a day; click **Check for updates** to check now)

| Message | Meaning |
|---|---|
| You have the latest version | Nothing to do |
| Version X.Y.Z is available | A newer version exists and can be downloaded in the background |
| Cannot reach the update source (BT-UPD-0102) | Offline; keep working as usual |
| The update is not signed by BIOTENSOR (BT-UPD-0104) | Nothing is installed, for your safety |
| Automatic updates are not set up in this build (BT-UPD-0101) | This build cannot update itself; install the new version from the website once |

How it works:

1. The app reads a signed `forge-update.json` from GitHub Releases and verifies its Ed25519 signature with a key built into the app before trusting it.
2. It downloads the installer in the background to `%APPDATA%\BIOTENSOR Vision Forge\updates\` and checks its size and SHA-256; a mismatching file is deleted (BT-UPD-0106).
3. Click **Restart to install v…**. Running work (such as training) stops; the app installs silently and reopens.
4. The AI Engine, Projects, licence and settings are kept. On the next start the panel says whether the update worked.

Only the manifest and installer requests leave the computer; no Project data is sent. To go back to the previous version, use the same panel (download the newest older signed release, then **Restart to roll back to v…**), then press **Go back to the pre-upgrade copy** on Home for any Project the newer version upgraded (see 4.8). All BT-UPD-01xx codes: [TROUBLESHOOTING.md](TROUBLESHOOTING.md).

> Automatic update has not yet been tested end to end with a real installer (install → update → roll back).

---

## 15. Keyboard shortcuts

Taken from the code of this version.

| Page | Key | Action |
|---|---|---|
| Dataset | Click / Shift+click / Ctrl+A | Select an image / a range / the whole page |
| Dataset | Esc | Clear selection |
| Dataset | 1–9 | Label selected images with Class 1–9 (Classification) |
| Dataset | 0 or Backspace | Clear the label |
| Dataset | Delete | Remove selected images from the Dataset |
| Dataset, Annotation | Ctrl+Z | Undo |
| Dataset, Annotation | Ctrl+Y or Ctrl+Shift+Z | Redo |
| Annotation (Classification) | 1–9 / 0 | Choose Class / clear the label |
| Annotation | ← / → | Previous / next image |
| Annotation (boxes / masks) | V / B / P / M / R / E | Select / Box / Polygon / Smart Select / Brush / Eraser |
| Annotation (boxes / masks) | 1–9 | Choose Class (and change the selected shape's Class) |
| Annotation (boxes / masks) | Delete or Backspace | Delete the selected shape |
| Annotation (boxes / masks) | Enter or double-click | Close the polygon |
| Annotation (boxes / masks) | Esc | Cancel the shape being drawn / clear selection |
| Annotation (boxes / masks) | Ctrl+C / Ctrl+V | Copy / paste shapes |
| Annotation (boxes / masks) | + (or =) / − | Zoom in / zoom out |
| Annotation (Smart Select) | Alt+click or Shift+click | Mark background |
| Status bar | Esc | Close the Background jobs / Notifications list |

---

## 16. Glossary

| Term | Meaning |
|---|---|
| AI Engine | The PyTorch part of the app used for training, export and model tests; installed separately from Home |
| AI Node | A workflow node that runs a model (Input / Output are not counted) |
| Annotation / Label | Information about what is in an image: the image's Class, a box, a polygon or a mask |
| Augmentation | Changing images during training (flip, rotate, lighting) so the model copes with variation |
| Batch size | Number of images processed together in one training step |
| Class | A category the model should tell apart, for example Normal / Defective |
| Confidence | How sure the model is of a prediction (0–100%) |
| Confusion Matrix | A table of actual Classes against predicted Classes |
| Data leakage | The same or near-identical images in both Train and Test, which inflates test results |
| Early Stopping | Training stops by itself when Validation results stop improving |
| Epoch | One full pass over the Train set |
| Export (Native) | Exporting a model as `model.safetensors` + `native.json` for Vision Runtime |
| F1 | The harmonic mean of Precision and Recall |
| False positive / false negative | Predicted present but not there / present but not found |
| IoU | Overlap between the predicted box (or mask) and the true one |
| License | The entitlement that sets which capabilities you can use and when it expires |
| mAP | Mean detection accuracy across Classes (mAP@0.5 uses IoU ≥ 0.5) |
| Dice | 2 × overlap of predicted and true masks ÷ (predicted area + true area), 0–100% |
| Overfitting | The model memorises the Train data instead of learning, so it does worse on new data |
| Precision / Recall | Share of predictions that are correct / share of real objects that are found |
| Project | The folder that holds one job's images, annotations, training results and models |
| Read-only | The Project can be viewed but not edited |
| Session | A group of images from one source, such as one video, used for leakage-free splits |
| Train / Validation / Test | Data to train on / to pick the model during training / for the final measurement |
| Vision Runtime | The BIOTENSOR program that runs exported models on site |
| Workflow | An Input → Model → Output processing chain designed on the Workflow page |
