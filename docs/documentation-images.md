# Screenshots and documentation images

Agents do not publish screenshots. Other images of the documentation, such as a diagram, are kept small, because every version that was ever committed stays in the repository and goes out with the push.

## No screenshots

Every new image stops at the [Privacy step](../README.md#privacy-check), because only a person can tell what it shows. Screenshots of each change made that stop routine, and the owner looks at the app before the merge anyway.

1. The operating guide of the agents and the text of every task tell them not to commit, link or attach a screenshot, also when the task asks for one.
2. When an agent submits work with new documentation images, they go back once. It takes the screenshots out of its unpublished commits and keeps only other images that a document needs.
3. An image that is still there after that asks you in Privacy, like any new image.

**Agents still take screenshots to test the app.** `browser-tool screenshot` writes them to `/tmp/browser-shots` in the container, outside the checkout, and the agent or reviewer opens them there. They are never committed or uploaded, so they never reach the Privacy step. For you, agents save [local captures](local-captures.md) of what changed on screen. The images that you ask an agent to show in a discussion are not published either.

## How images stay small

1. The operating guide tells agents to run `image-optimize SOURCE DESTINATION.webp` before the first commit of an image, and to look at the result.
2. When an agent submits its work, the dispatcher measures the documentation images in every commit that GitHub does not have yet. An image is heavy when an optimized version saves at least 50 KB and takes at most 60% of its size.
3. Heavy images go back to the agent, which replaces them, updates the links and rebuilds its unpublished commits without the originals. It gets up to two turns for this.

These turns and the one for screenshots do not count as failed verifications. If heavy images are left, or the check itself fails, the work goes on. The output of the job lists them, and the timeline of the issue shows how many are left. Images never stop finished work.

## Format

`image-optimize` writes WebP with quality 85, or lossless WebP when that is smaller, which is usual for a flat interface. The longest side is at most 1920 pixels. Metadata is removed, except for a color profile. GitHub shows WebP in Markdown.

Measured with screenshots of a 3D game at 1280 × 720, and at 390 × 844 for the phone:

| Screenshot | PNG | PNG, 256 colors | JPEG 85 | WebP 85 |
| --- | --- | --- | --- | --- |
| 3D scene | 853 KB | 208 KB | 184 KB | 126 KB |
| 3D scene, phone | 261 KB | 70 KB | 75 KB | 50 KB |
| Panel with text over the scene | 584 KB | 174 KB | 67 KB | 28 KB |

Small text stays readable in all of them.

## Which images count

- PNG, JPEG, WebP, BMP and TIFF files in a `docs`, `doc`, `documentation`, `captures` or `screenshots` folder.
- Images that a Markdown file changed by the work shows, wherever they are.

Files under `public`, `static`, `src`, `app`, `dist` or a test folder are left alone, because the app may need their exact format. So are GIF, SVG and images with several frames.

## Limits

- Images that are already on GitHub are not touched, and neither is finished work that only waits for your decision. If you resume stopped work and the agent takes another turn, its images are checked like any other.
- In an edit discussion, new and heavy images are only listed when it ends. Ask the agent to take out or optimize them before you push the update.
- GitHub Copilot does not use the agent image. Put the rule in the repository's own instructions if it should follow it.
- The agent image contains the tool and the guide, so use **Restart containers** (**r**) after updating. Until then the job says that the images were not checked.
