# Captures and documentation images

Agents make two kinds of images. A capture shows what a pull request changes, and goes with its text on GitHub. A documentation image is part of the repository.

## Captures of a pull request

**At most two for each update, and never in the repository.** An update is the first version of a pull request or a later push to it.

1. The agent leaves up to two captures in `.git/dispatcher-captures` of its checkout, each with a caption in a `.txt` file next to it. If there are more, the first two by name are used.
2. The Privacy step shows each one as **New image to look at**, before the tests and the push. Press **v** to see it, **a** to accept it or **x** to leave it out. Leaving one out does not send the work back to the agent. The same capture does not ask again.
3. After the push, BranchValet uploads the accepted ones with GitHub CLI. They appear below the text that describes the changes: the description of a new pull request, or the comment of a later update.

What you see and what is uploaded is the same file: a WebP that BranchValet makes again in a container without network, so it has no metadata. Captions go through the privacy check with the rest of the text. From Duet you can leave a capture out, but you accept it in the console, where you can see it.

**Captures in the commits go back to the agent.** A new image in a `captures` or `screenshots` folder counts as one, unless a Markdown file outside that folder shows it and changes in the same work. The agent gets the same two turns as for heavy images. If they are still there after that, the work goes on and Privacy asks about each one.

**Uploading needs GitHub CLI 2.99 or later**, signed in with `gh auth login` or a classic token, and write access to the repository. Check it with `gh --version`. GitHub Enterprise Server is not supported. If an upload fails, the text is published without the captures, and the output and the timeline say so.

**An upload is hard to take back.** Anyone can open the captures of a public repository. GitHub does not document how to delete an uploaded file, so look before you accept.

## Documentation images

A PNG of a 3D scene is large, and every version that was ever committed stays in the repository and goes out with the push. BranchValet therefore keeps these images small.

### How it works

1. The operating guide of the agents tells them to run `image-optimize SOURCE DESTINATION.webp` before the first commit of an image, and to look at the result.
2. When an agent submits its work, the dispatcher measures the documentation images in every commit that GitHub does not have yet. An image is heavy when an optimized version saves at least 50 KB and takes at most 60% of its size.
3. Heavy images go back to the agent, which replaces them, updates the links and rebuilds its unpublished commits without the originals. It gets up to two turns for this, and they do not count as failed verifications.

If heavy images are left after that, or the check itself fails, the work goes on. The output of the job lists them, and the timeline of the issue shows how many are left. Images never stop finished work.

### Format

`image-optimize` writes WebP with quality 85, or lossless WebP when that is smaller, which is usual for a flat interface. The longest side is at most 1920 pixels. Metadata is removed, except for a color profile. GitHub shows WebP in Markdown.

Measured with screenshots of a 3D game at 1280 × 720, and at 390 × 844 for the phone:

| Screenshot | PNG | PNG, 256 colors | JPEG 85 | WebP 85 |
| --- | --- | --- | --- | --- |
| 3D scene | 853 KB | 208 KB | 184 KB | 126 KB |
| 3D scene, phone | 261 KB | 70 KB | 75 KB | 50 KB |
| Panel with text over the scene | 584 KB | 174 KB | 67 KB | 28 KB |

Small text stays readable in all of them.

### Which images count

- PNG, JPEG, WebP, BMP and TIFF files in a `docs`, `doc`, `documentation`, `captures` or `screenshots` folder.
- Images that a Markdown file changed by the work shows, wherever they are.

Files under `public`, `static`, `src`, `app`, `dist` or a test folder are left alone, because the app may need their exact format. So are GIF, SVG and images with several frames.

## Limits

- Images that are already on GitHub are not touched, and neither is finished work that only waits for your decision. If you resume stopped work and the agent takes another turn, its images are checked like any other.
- In an edit discussion, heavy images and captures in the commits are only listed when it ends. Ask the agent to fix them before you push the update.
- GitHub Copilot does not use the agent image, and its captures are not collected. Put the rule in the repository's own instructions if it should follow it.
- The agent image contains the tool, and the guide with these rules, so use **Restart containers** (**r**) after updating.
