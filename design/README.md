# Paper and ink: a visual direction for Inwitness

Files: `tokens.css` (every raw value; light set, dark set twice), `kit.css` (primitives from tokens only), this README.
In the app, the scope `.look-paper-ink` becomes `:root`.

## Direction
The document is the hero. Every page, thumbnail and certificate is paper white with a soft shadow in both themes, the way a contract looks on a desk; the chrome around it is calm grey and goes dark at night. Signers wear highlighter colours with their initials, and one ink-blue accent marks what you can press. It is the familiar structure of DocuSign without its clutter, so a client on a phone recognises what to do.

## Palette
Ink blue (OKLCH hue 266) is the accent because no state uses blue: Completed is green, Expired amber, Declined red, Waiting neutral grey. The highlighter hues (marigold 89, teal 194, violet 298, rose 357) are measured clear of the accent and of the states, and never stand alone: every signer chip carries initials.

## Type
Source Sans 3, a humanist sans, reads warmly at small sizes and has true tabular figures for times and counts. Pages are set in Source Serif 4 because that is what a contract PDF looks like; the typed signature is a script face the signer picks. Fonts: Source Sans 3 for the interface; pages in Source Serif 4, as a contract PDF would be.

`hb-signature-stamp` fits and clips to the full field rectangle on the signing preview. The preview draws the field edge outside that rectangle to leave the full proof band visible at phone widths. The preview and PDF use the same bottom band and left alignment for the proof, with typed and drawn ink centred above it. The proof uses the muted paper ink in both themes and wraps at 6.5 pt when it needs multiple lines. A field too small for the full proof shows only the ink inside the field, and the download places the proof elsewhere on the page. The field list uses `hb-fbox-stamp` to show the same ink inside its touch-sized row. The row’s accessible name uses the typed value or “Drawn on screen”.

`hb-pdf-overlay-readonly` makes the PDF field layer passive and uses the existing signer washes and edges on its read-only field boxes. The role list shows the full labels.

## Button roles
- **Primary** (filled accent): the one action a group exists for: New agreement, Send, Finish. At most one per group.
- **Secondary** (outlined, the default): everything else that does something, Cancel included, always.
- **Destructive**: the secondary's twin in red (Void agreement, Decline). Never the primary, and it confirms first.
- **Icon** (no edge): 44 px square controls with an `aria-label` or visually hidden action text. The theme row in the public phone menu uses the icon treatment at full width with a visible action name.
- Buttons have 8px corners; tags are pills, so a pill always means a label, never something to press.

## Public help

- `hb-site-foot` shares muted links across the public, member, signer and sign-in footers. Links underline on hover and use the kit's focus ring. Muted text meets the 4.5:1 contrast floor on the footer surface in both themes.
- `hb-site-foot-map` places Product, Help and Legal beside the Inwitness name and tagline, with a ruled copyright bar below. On phones the brand stacks above Product and Help, and Legal spans both columns. The member, signer and sign-in links wrap in `hb-site-foot-links`, with copyright beside them on desktop and below them on phones.
- `hb-prose-index` gives guide titles full-height link targets. `hb-guide-thumb` uses the full width inside each padded frame and shows the top of tall previews. The thumbnail sits above the title on phones and beside it on desktop. `hb-guide-picture` sizes the article pictures and `hb-guide-image-link` opens the displayed crop at 2× in the current theme.
- `hb-guide-overview`, `hb-guide-flow`, `hb-guide-legend` and `hb-guide-note` group prerequisites, ordered actions, status chips and notes. Flow lines use neutral ink and run vertically on phones. `hb-guide-step-number` puts the step number in every guide heading.
- Guide notes use the banner's line border and medium radius. The icon carries the accent for tips or the warning colour for cautions.
- The public header keeps the full product lockup and account actions on one line. The phone row fits at 320 px with **Start free** and the **Menu** button. **Sign in** moves into the sheet below 360 px.
- `hb-brand-tiles` and `hb-brand-preview` show logo variants on fixed light and dark grounds, stacked at 640 px and below. `hb-brand` draws a full-width divider between sections. Both `hb-brand-download` sections put file metadata directly under the heading. `hb-brand-colours` lays out swatches and their hex values. The assets page reads both grounds and both accent colours from the theme token declarations.

## What changed and why
Refined from the first tab: a page thumbnail now leads every row (the one element only this product has), the current item in the rail is a step darker so it reads on the grey rail (4.9:1 for muted text on it), and the next-field guide is an ink flag on the page itself, as DocuSign's is, rather than a button at the bottom. For the prototype the current rail item also carries a 3px ink bar at its left edge (3:1 or more against the rail and the item), and the kit gained the shared building blocks the screens compose: card, banner, dialog, menu, steps, switch, meter, timeline, facts and empty state. Round 2 (2 Dec 2026): the rail bar is drawn as a border, so Windows high contrast keeps it; nested rail items for the library's folders; Inwitness's own small mark for signed pages (Signed with Inwitness and the agreement ID, in paper colours in both themes, 6.25:1); and one email card with attachments, shared by the phone and desktop emails.

### App integration (Phase 1a, Stage A1)
- **Root scoping:** In `tokens.css` and `kit.css`, `.look-paper-ink` is now `:root` (so `:root[data-theme=dark]` and `@media (prefers-color-scheme: dark) { :root:not([data-theme]) }` match cleanly on `<html>`, and button/dialog rules work inside top-layer `<dialog>` and future vendor modals).
- `--hb-font-ui` and `--hb-font-doc` use the Inwitness Sans and Inwitness Serif 400–600 weight WOFF2 files through `next/font/local`. The browser stamp preview and PDF stamp load matching handwriting, italic serif and sans outlines. Browser previews use WOFF2 where available and the original Dancing Script TTF. PDF stamping uses upstream TTFs. Give public font updates a new URL so previously cached assets remain immutable.
- **Supported floor and max-widths:** Narrow floor is **320px** (WCAG 1.4.10 Reflow), with desktop `max-width` caps via `--hb-page-max` (1120px), `--hb-main-max` (1200px), `--hb-prose-max` (680px), `--hb-hero-max` (640px), and `--hb-phone-max` (520px). Added `--hb-text-2xl` (32px), `--hb-drawer-w` (280px), `--hb-logo-lg` (44px), and `--hb-z-dialog` (40).
- **Primitives added to `kit.css`:**
  - Public front-door chrome (`hb-site`, `hb-site-head`, `hb-site-main`, `hb-site-foot`, `hb-hero-band`, `hb-section`, `hb-step-grid`, `hb-feature-grid`, `hb-prose` with paired `ul` and `ol` rules) and quiet centered auth layout (`hb-quiet`, `hb-auth-card`, `hb-or`) promoted from `ps-quiet` / `ps-auth`.
  - Native top-layer modal `<dialog class="hb-dialog">` and mobile navigation `<dialog class="hb-drawer">` (explicit `margin: auto`, typography/wrap resets, `display` only on `[open]`) and `[popover]` (`hb-popover` with layout on `hb-popover-inner`).
  - Responsive table/list primitives (`hb-table-wrap` with `position: relative` so `.hb-sr` headers stay contained, `hb-mobile-list` / `hb-mobile-row`, `hb-desktop-only` / `hb-mobile-only`, `hb-cell-stack`, `hb-row-actions`).
  - Layout helpers (`hb-stack`, `hb-stack-sm`, `hb-stack-xs`, `hb-cols-2`, `hb-cols-main`, `hb-inline`, `hb-grow`, `hb-push`, `hb-gap-top`, `hb-hero-actions`, `hb-hero-alt`, `hb-org-mark-lg`, `hb-org-mark-text`) and signature style variants (`hb-sig-serif`, `hb-sig-print`, `hb-sigpaper`) promoted from artboard `ps-*` / `pp-*` rules.
  - Theme toggle classes `hb-theme-when-light` and `hb-theme-when-dark` select the icon and the action name together. Icon-only controls clip the active name with `hb-sr`. The phone menu shows the active name as a visible row label.
  - Removed `.hb-banner[data-state=info]` accent tint so purely informational callouts stay neutral (surface wash, muted icon).
  - `.hb-table td` inherits `overflow-wrap: anywhere` from `:root` instead of the weaker `break-word`.
- **Exceptions for non-CSS surfaces:** The [logo and icons](#logo-and-icons) mirror tokens in standalone artwork.

### App integration (Phase 1a, Stage A2 & phone layout fixes)
- **Phone single-row chrome:** On phones (`<= 900px` member app, `<= 768px` public chrome), the member org switcher moves into `<dialog class="hb-drawer">`. Mobile agreement list rows use explicit `grid-template-columns: minmax(0, 1fr)` and keep state pills to concise machine text so person names and titles wrap cleanly without overlapping action buttons.
- **Editor & wizard tokens:** Added `--hb-palette-w` (216px) and `--hb-inspector-w` (272px) in `tokens.css`.
- **Editor, wizard & detail primitives added to `kit.css`:** Promoted `hb-wiz-bar`, `hb-foot`, `hb-foot-end`, `hb-filecard`, `hb-dropzone`, `hb-plist`, `hb-srow`, `hb-prow`, `hb-who`, `hb-status`, `hb-youline`, `hb-add-grid`, `hb-sendplan`, `hb-order`, `hb-crumbs`, `hb-placing`, `hb-editor`, `hb-tool`, `hb-pdf-stage`, `hb-pdf-page-box`, `hb-pdf-canvas-wrap`, `hb-pdf-overlay`, `hb-placed-field`, `hb-resize-handle`, `hb-thumbs`, `hb-thumbcell`, and `hb-preview-dialog`.

### App integration (Phase 1b, Stage B1)
- **Identity-provider appearance aliases (`tokens.css`):** Added `--hb-clerk-primary`, `--hb-clerk-on-primary`, `--hb-clerk-bg`, `--hb-clerk-text`, `--hb-clerk-muted`, `--hb-clerk-input-bg`, `--hb-clerk-border` (aliased to full-strength `--hb-color-ink` because the provider fades `colorBorder`), `--hb-clerk-danger`, and `--hb-clerk-good` on `:root`, so vendor components follow light and dark tokens without colliding with vendor CSS custom property names.
- **Auth & drawer primitives (`kit.css`):** Added `.hb-auth-clerk`, `.hb-auth-head`, `.hb-drawer-scroll`, `.hb-clerk-card`, `.hb-clerk-input`, `.hb-clerk-social-btn` (shared by both block and icon social buttons), `.hb-clerk-primary-btn`, and `.hb-clerk-switcher-btn`, enforcing 44 px minimum target height and 3:1 control edge contrast (`--hb-color-edge`) in both themes, plus dark-mode monochrome provider icon inversion.

### Agreement evidence (Phase 2, Stage 1)

- Fingerprints use the native `hb-details` disclosure. `hb-hash` wraps full monospace digests within their card at phone widths. Adjacent disclosures share a divider.

### Signing order (Phase 3, Stage 1)

- Documents & people uses the kit switch and numbered signer rows. `hb-srow-ordered` gives the grip and number a shared `hb-signer-position` cell. `hb-reorder-handle` uses the icon button target and captures touch on the handle. Focus the handle and use the arrow keys to reorder. On narrow screens the icon action stays in the row and the text action moves below.
- `hb-order-numbered`, `hb-prow-numbered` and `hb-done-order-numbered` give the existing review, detail and Done rows a column using the step-number token. The early signer view shares the signer frame and centered `hb-done` layout. `hb-sign-status-icon` uses the existing success colors for Done and the waiting colors for the early-turn hourglass.

### Decline and void (Phase 3, Stage 2)

- The closure reason uses the kit textarea and destructive confirmation button. The signing dialog uses `hb-dialog-sheet` to sit at the bottom on phones, with stacked actions. `hb-menu-item-danger` applies the destructive colour to Decline to sign. The app bar menu floats above the consent sheet.
- Closed signer screens share `SignerFrame` and the centered `hb-done` layout. The status icon uses the danger colors for decline and void and the warning colors for expiry. `hb-reason` preserves line breaks and wraps a full reason in the sender's detail and list. The development mailbox shows the rendered emails in its paper-colored preview.

### Reminders, expiry and correction (Phase 3, Stage 3)

| Job | Screen | Question | Action |
|---|---|---|---|
| Give signers a deadline | Review | How long can people sign? | Send with the chosen deadline and reminder interval |
| Follow up with an unsigned person | Agreement | Who can I remind, and when? | Remind now |
| Find agreements due soon | Waiting for others | Which deadlines are within seven days? | Select the deadline filter |
| Fix an address | Agreement and correct dialog | Where should the replacement invitation go? | Save and resend |
| Open an expired link | Signer frame | When did this close? | Read the dated closure |

Review and detail compose the existing form and card primitives. The reminder and correction actions wrap inside the signer row. A bounced row uses the danger state tag and an alert icon. The correction dialog uses the existing phone sheet and the same name and email fields for a correction or replacement. The reminder, bounce and expiry emails use the shared transactional email card.

The progress artboard shows an agreement-level Remind control. The spec puts Remind now on each eligible signer row. The reminder artboard's calendar date is a sample. The live deadline includes its local time and zone label.

### Library and agreement views (Phase 4, Stage 1)

- Agreement rows and Library folder, document and agreement rows share the stretched title link. `hb-row-target` contains the real `hb-row-link`, whose pseudo-element covers the row. The visible title supplies the link name. `hb-row-control` keeps each independent action above that hit area. Native link behavior supplies keyboard activation and new-tab clicks. An aria-hidden chevron replaces the duplicate Open action.
- List addresses carry structured filters. Agreements uses `folder` (ID or `root`), `sender` (the member ID of a sender in the loaded list), `date` (calendar date) and `deadline=week` beside `view`. Library uses `kind` and Templates uses `owner=mine`. Unknown and stale values use the defaults, and clearing removes the parameter. Structured filter changes follow the view's browser-history behavior and filter the loaded data. The free-text search stays in component state because it can contain personal details.
- `ActionMenu` uses `hb-action-popover` and the browser's auto popover for New agreement, signer actions and agreement More. The trigger controls the popover and the inner `hb-menu` supplies the layout. First focus goes to the first enabled item. Escape and outside dismissal use the browser's behavior, and closing returns lost focus to the trigger. Menu actions that open a dialog close the popover first so the dialog can restore focus to the trigger. `Dialog` sets its intended native `autofocus` before `showModal()`.
- `hb-table-adaptive` stacks mixed library rows on phones and keeps their actions beneath the title. Hover applies to the whole stacked row. `hb-folder-mark` gives a folder the same visual anchor as a document thumbnail. `hb-link-button` styles an action that opens linked records. `hb-gap-bottom` separates the source banner from the wizard cards.
- `hb-row-compact` puts a short library row’s menu beside its title and date on phones. `hb-seg-compact` tightens the Library filter spacing at phone widths. `hb-role-row` places a role beside its person on desktop and stacks them on phones. `hb-cols-stretch` and `hb-card-actions` align card actions across a grid. `hb-points-field` sizes a PDF coordinate input and `hb-align-end` aligns a control with adjacent inputs.
- `hb-head-flush` lets the surrounding stack set the gap below a page heading. `hb-picker-button` puts the current selection and change cue in one outlined control that opens a picker.
- `hb-seg-three` keeps the phone inbox's three quick views on one row and wraps their labels at the narrow floor. Drafts, All and the Library tree are in the phone drawer. Folder and agreement moves use the same folder paths and the kit's dialog sheet on phones.

### Team agreement visibility (Phase 5, Stage 1)

| Job | Screen | Question | Action |
|---|---|---|---|
| Find work across the organization | Everyone | Who sent this agreement? | Open it in the existing desktop table or phone list |
| Understand a colleague's agreement | Agreement | Who has signed, and what happened? | Read its people and activity, or download its files |
| Continue a colleague's work | Take over as sender | Which responsibilities move to me? | Confirm in the native dialog and phone sheet |

Everyone reuses the Agreement rail and list rows. The confirmation uses the existing `hb-dialog` and `hb-dialog-sheet` primitives. Its body explains the sender controls and notification change before the primary action, and focus starts on Cancel.

### Public landing page

- **Public navigation, 9 Dec 2026.** The desktop header shows six flat links while they fit, following rules 1 and 3 of *Public header navigation for small SaaS products*. Rule 8 gives Pricing its own page so visitors can find the sending allowance and what is free. Rule 9 keeps global destinations page-based. Rule 10 puts the Sign in text link beside the single boxed Start free action. The cookie-indicated member state shows Agreements as the primary action.
- Up to 840 px, where the six links and the account actions no longer fit one row beside a 17 px desktop scrollbar, the header switches to the compact row. The phone row combines the primary action with an icon-only Menu control under rule 2. Its accessible name is “Menu”. Rules 6 and 7 guide the full-height native modal dialog, which contains flat links, a labelled theme row under rule 12, and the account actions. The sheet uses the kit's 44 px controls, blocks background interaction and scrolling, and restores trigger focus on dismissal. Desktop and sheet links underline the current page in neutral ink.
- Public navigation and action menus require Safari 17+, Chrome 114+ or Edge 114+. **New agreement**, **More** and the signer’s menu use the native Popover API. Without it, the menu with **Download PDF**, **Decline to sign** and **Help** does not open. The public navigation sheet uses the native dialog top layer and the kit's `hb-site-menu` modifier. The `hb-site-icon` modifier draws the header and sheet icon controls on the surrounding surface.
- Signing pages load PDFs with the legacy PDF.js build and its matching self-hosted worker. Both include polyfills for missing Map and WeakMap insertion methods, `Promise.withResolvers()` and `ArrayBuffer.prototype.transferToFixedLength()`. Consent waits for the first page to draw and pass its image and font checks. Finish also waits for every page with the signer's fields. Distant pages keep their check result when the bitmap is released. The `/try` regression test removes those APIs from Chromium’s page and worker to simulate gaps in older Safari, Firefox and Chromium browsers and checks for printed text on the sample. It does not establish a minimum signing browser version.
- The landing page composes the hero, section, card, numbered step and disclosure primitives. Its illustrations use native WebP density variants and follow the same explicit and device theme selectors as the toggle. The proof illustration opens the full-size image. If the hero illustration is unavailable, the certificate preview sits on a neutral desk and is capped by `--hb-landing-sample-max`.
- `hb-landing-film` puts the demo heading and summary to the left of the player on desktop and above it on phones. `hb-video-frame` reserves a 16:9 box with the kit's rounded corners and theme background. The film uses the same poster in both themes and keeps the browser's playback and caption controls.
- The signature forms diagram uses the kit’s ink, surface and edge tokens. Its accent identifies the form Inwitness provides. The diagram stacks at phone widths to preserve its label size.

## Rules this kit keeps
- State is a word plus an icon (Waiting: hourglass, Completed: check, Declined: cross, Expired: clock, Draft: pen and a dashed edge), never colour alone.
- Signers are an entity colour, never a state, and always carry their initials; their fields sit on paper in both themes.
- Pages, thumbnails and the organization's logo tile never follow the theme: a page is paper, and a logo is the logo.
- Weight never marks state; every state wears the weight of its neighbours.
- 44px targets; the focus ring is set once at the root; typed text wraps, never truncates.

## Contrast (measured ratios; text 4.5:1, edges 3:1)
| Theme | Kind | Pair | Colours | Ratio | |
|---|---|---|---|---|---|
| light | text | ink on bg | `#19202A` on `#FFFFFF` | 16.39:1 | pass |
| light | text | ink on rail | `#19202A` on `#F4F5F7` | 15.02:1 | pass |
| light | text | ink on canvas | `#19202A` on `#E8EBEF` | 13.70:1 | pass |
| light | text | ink on current | `#19202A` on `#E3E7EC` | 13.20:1 | pass |
| light | text | ink on hover | `#19202A` on `#EEF0F3` | 14.35:1 | pass |
| light | text | ink on accent wash | `#19202A` on `#E8EDFB` | 14.00:1 | pass |
| light | text | muted on bg | `#5A6372` on `#FFFFFF` | 6.07:1 | pass |
| light | text | muted on rail | `#5A6372` on `#F4F5F7` | 5.56:1 | pass |
| light | text | muted on raised | `#5A6372` on `#FFFFFF` | 6.07:1 | pass |
| light | text | muted on accent wash | `#5A6372` on `#E8EDFB` | 5.18:1 | pass |
| light | text | muted on current | `#5A6372` on `#E3E7EC` | 4.88:1 | pass |
| light | text | accent link on bg | `#2447C2` on `#FFFFFF` | 7.62:1 | pass |
| light | text | accent link on raised | `#2447C2` on `#FFFFFF` | 7.62:1 | pass |
| light | text | label on primary | `#FFFFFF` on `#2447C2` | 7.62:1 | pass |
| light | text | label on primary, hover | `#FFFFFF` on `#1C3AA3` | 9.62:1 | pass |
| light | text | destructive label | `#B3261E` on `#FFFFFF` | 6.54:1 | pass |
| light | text | destructive label, hover | `#B3261E` on `#FCEBE9` | 5.66:1 | pass |
| light | text | count chip | `#FFFFFF` on `#19202A` | 16.39:1 | pass |
| light | text | Completed | `#1A6B3C` on `#E2F2E7` | 5.63:1 | pass |
| light | text | Waiting | `#414A57` on `#ECEEF1` | 7.71:1 | pass |
| light | text | Declined | `#B3261E` on `#FCEBE9` | 5.66:1 | pass |
| light | text | Expired | `#8A5200` on `#FCF0DB` | 5.67:1 | pass |
| light | text | Draft | `#5A6372` on `#FFFFFF` | 6.07:1 | pass |
| light | text | page text | `#1E242C` on `#FFFFFF` | 15.63:1 | pass |
| light | text | page muted | `#59616E` on `#FFFFFF` | 6.25:1 | pass |
| light | text | guide label | `#FFFFFF` on `#2447C2` | 7.62:1 | pass |
| light | text | signer 1 label on its wash | `#5E4A00` on `#FFF3C4` | 7.68:1 | pass |
| light | text | signer 2 label on its wash | `#0A4F4E` on `#D8F1EF` | 7.92:1 | pass |
| light | text | signer 3 label on its wash | `#4A2A80` on `#F0E8FB` | 9.12:1 | pass |
| light | text | signer 4 label on its wash | `#7A1E4A` on `#FCE3EC` | 8.21:1 | pass |
| light | text | signer 1 chip on page | `#5E4A00` on `#FFFFFF` | 8.55:1 | pass |
| light | text | signer 2 chip on page | `#0A4F4E` on `#FFFFFF` | 9.37:1 | pass |
| light | text | signer 3 chip on page | `#4A2A80` on `#FFFFFF` | 10.86:1 | pass |
| light | text | signer 4 chip on page | `#7A1E4A` on `#FFFFFF` | 9.94:1 | pass |
| light | text | ink on a warning banner | `#19202A` on `#FCF0DB` | 14.54:1 | pass |
| light | text | ink on a problem banner | `#19202A` on `#FCEBE9` | 14.20:1 | pass |
| light | text | ink on a done banner | `#19202A` on `#E2F2E7` | 14.12:1 | pass |
| light | text | ink on surface | `#19202A` on `#F4F5F7` | 15.02:1 | pass |
| light | text | muted on surface | `#5A6372` on `#F4F5F7` | 5.56:1 | pass |
| light | text | done step number | `#1A6B3C` on `#FFFFFF` | 6.54:1 | pass |
| light | text | muted on hover (menu) | `#5A6372` on `#EEF0F3` | 5.31:1 | pass |
| light | edge | control edge on raised | `#858E9B` on `#FFFFFF` | 3.31:1 | pass |
| light | edge | control edge on bg | `#858E9B` on `#FFFFFF` | 3.31:1 | pass |
| light | edge | control edge on rail | `#858E9B` on `#F4F5F7` | 3.04:1 | pass |
| light | edge | primary fill on bg | `#2447C2` on `#FFFFFF` | 7.62:1 | pass |
| light | edge | destructive edge | `#B3261E` on `#FFFFFF` | 6.54:1 | pass |
| light | edge | selected choice edge, focus | `#2447C2` on `#E8EDFB` | 6.51:1 | pass |
| light | edge | focus ring on bg | `#2447C2` on `#FFFFFF` | 7.62:1 | pass |
| light | edge | focus ring on rail | `#2447C2` on `#F4F5F7` | 6.99:1 | pass |
| light | edge | draft dashed edge | `#858E9B` on `#FFFFFF` | 3.31:1 | pass |
| light | edge | active field outline | `#2447C2` on `#FFFFFF` | 7.62:1 | pass |
| light | edge | signer 1 field edge on page | `#9C7A00` on `#FFFFFF` | 4.04:1 | pass |
| light | edge | signer 2 field edge on page | `#0E7C7B` on `#FFFFFF` | 5.01:1 | pass |
| light | edge | signer 3 field edge on page | `#7A4CC2` on `#FFFFFF` | 5.77:1 | pass |
| light | edge | signer 4 field edge on page | `#C23B78` on `#FFFFFF` | 5.01:1 | pass |
| light | edge | current nav bar on rail | `#2447C2` on `#F4F5F7` | 6.99:1 | pass |
| light | edge | current nav bar on the current item | `#2447C2` on `#E3E7EC` | 6.14:1 | pass |
| light | edge | meter fill on its track | `#2447C2` on `#F4F5F7` | 6.99:1 | pass |
| light | edge | switch knob, off | `#858E9B` on `#F4F5F7` | 3.04:1 | pass |
| light | edge | switch knob, on | `#FFFFFF` on `#2447C2` | 7.62:1 | pass |
| light | info | current nav item fill on rail (informational) | `#E3E7EC` on `#F4F5F7` | 1.14:1 | - |
| dark | text | ink on bg | `#E7EAEF` on `#14181E` | 14.77:1 | pass |
| dark | text | ink on rail | `#E7EAEF` on `#1A1F26` | 13.73:1 | pass |
| dark | text | ink on canvas | `#E7EAEF` on `#0E1115` | 15.69:1 | pass |
| dark | text | ink on current | `#E7EAEF` on `#2C333D` | 10.57:1 | pass |
| dark | text | ink on hover | `#E7EAEF` on `#252C35` | 11.68:1 | pass |
| dark | text | ink on accent wash | `#E7EAEF` on `#1F2A47` | 11.76:1 | pass |
| dark | text | muted on bg | `#A0A9B6` on `#14181E` | 7.50:1 | pass |
| dark | text | muted on rail | `#A0A9B6` on `#1A1F26` | 6.98:1 | pass |
| dark | text | muted on raised | `#A0A9B6` on `#1E242C` | 6.58:1 | pass |
| dark | text | muted on accent wash | `#A0A9B6` on `#1F2A47` | 5.97:1 | pass |
| dark | text | muted on current | `#A0A9B6` on `#2C333D` | 5.37:1 | pass |
| dark | text | accent link on bg | `#8EA6F4` on `#14181E` | 7.56:1 | pass |
| dark | text | accent link on raised | `#8EA6F4` on `#1E242C` | 6.63:1 | pass |
| dark | text | label on primary | `#FFFFFF` on `#4467E6` | 4.85:1 | pass |
| dark | text | label on primary, hover | `#FFFFFF` on `#3A5CD6` | 5.70:1 | pass |
| dark | text | destructive label | `#F19A90` on `#1E242C` | 7.27:1 | pass |
| dark | text | destructive label, hover | `#F19A90` on `#3A1C1A` | 7.18:1 | pass |
| dark | text | count chip | `#14181E` on `#E7EAEF` | 14.77:1 | pass |
| dark | text | Completed | `#7FD39C` on `#16301F` | 7.92:1 | pass |
| dark | text | Waiting | `#C7CDD6` on `#262C35` | 8.79:1 | pass |
| dark | text | Declined | `#F19A90` on `#3A1C1A` | 7.18:1 | pass |
| dark | text | Expired | `#EDC06E` on `#33270F` | 8.60:1 | pass |
| dark | text | Draft | `#A0A9B6` on `#14181E` | 7.50:1 | pass |
| dark | text | page text | `#1E242C` on `#FFFFFF` | 15.63:1 | pass |
| dark | text | page muted | `#59616E` on `#FFFFFF` | 6.25:1 | pass |
| dark | text | guide label | `#FFFFFF` on `#2447C2` | 7.62:1 | pass |
| dark | text | signer 1 label on its wash | `#5E4A00` on `#FFF3C4` | 7.68:1 | pass |
| dark | text | signer 2 label on its wash | `#0A4F4E` on `#D8F1EF` | 7.92:1 | pass |
| dark | text | signer 3 label on its wash | `#4A2A80` on `#F0E8FB` | 9.12:1 | pass |
| dark | text | signer 4 label on its wash | `#7A1E4A` on `#FCE3EC` | 8.21:1 | pass |
| dark | text | signer 1 chip on page | `#5E4A00` on `#FFFFFF` | 8.55:1 | pass |
| dark | text | signer 2 chip on page | `#0A4F4E` on `#FFFFFF` | 9.37:1 | pass |
| dark | text | signer 3 chip on page | `#4A2A80` on `#FFFFFF` | 10.86:1 | pass |
| dark | text | signer 4 chip on page | `#7A1E4A` on `#FFFFFF` | 9.94:1 | pass |
| dark | text | ink on a warning banner | `#E7EAEF` on `#33270F` | 12.11:1 | pass |
| dark | text | ink on a problem banner | `#E7EAEF` on `#3A1C1A` | 12.80:1 | pass |
| dark | text | ink on a done banner | `#E7EAEF` on `#16301F` | 11.79:1 | pass |
| dark | text | ink on surface | `#E7EAEF` on `#1A1F26` | 13.73:1 | pass |
| dark | text | muted on surface | `#A0A9B6` on `#1A1F26` | 6.98:1 | pass |
| dark | text | done step number | `#7FD39C` on `#14181E` | 9.92:1 | pass |
| dark | text | muted on hover (menu) | `#A0A9B6` on `#252C35` | 5.94:1 | pass |
| dark | edge | control edge on raised | `#7D8794` on `#1E242C` | 4.29:1 | pass |
| dark | edge | control edge on bg | `#7D8794` on `#14181E` | 4.89:1 | pass |
| dark | edge | control edge on rail | `#7D8794` on `#1A1F26` | 4.55:1 | pass |
| dark | edge | primary fill on bg | `#4467E6` on `#14181E` | 3.67:1 | pass |
| dark | edge | destructive edge | `#F19A90` on `#1E242C` | 7.27:1 | pass |
| dark | edge | selected choice edge, focus | `#8EA6F4` on `#1F2A47` | 6.02:1 | pass |
| dark | edge | focus ring on bg | `#8EA6F4` on `#14181E` | 7.56:1 | pass |
| dark | edge | focus ring on rail | `#8EA6F4` on `#1A1F26` | 7.03:1 | pass |
| dark | edge | draft dashed edge | `#7D8794` on `#14181E` | 4.89:1 | pass |
| dark | edge | active field outline | `#2447C2` on `#FFFFFF` | 7.62:1 | pass |
| dark | edge | signer 1 field edge on page | `#9C7A00` on `#FFFFFF` | 4.04:1 | pass |
| dark | edge | signer 2 field edge on page | `#0E7C7B` on `#FFFFFF` | 5.01:1 | pass |
| dark | edge | signer 3 field edge on page | `#7A4CC2` on `#FFFFFF` | 5.77:1 | pass |
| dark | edge | signer 4 field edge on page | `#C23B78` on `#FFFFFF` | 5.01:1 | pass |
| dark | edge | current nav bar on rail | `#8EA6F4` on `#1A1F26` | 7.03:1 | pass |
| dark | edge | current nav bar on the current item | `#8EA6F4` on `#2C333D` | 5.41:1 | pass |
| dark | edge | meter fill on its track | `#4467E6` on `#1A1F26` | 3.41:1 | pass |
| dark | edge | switch knob, off | `#7D8794` on `#1A1F26` | 4.55:1 | pass |
| dark | edge | switch knob, on | `#FFFFFF` on `#4467E6` | 4.85:1 | pass |
| dark | info | current nav item fill on rail (informational) | `#2C333D` on `#1A1F26` | 1.30:1 | - |

### App additions (Stage A3 — Signer flow, email templates, and closing design-review refinements)

- **Wizard header & single-row pager:** `.hb-wiz-head` keeps the wizard title and close button on one row across all viewports; `.hb-pager` and `.hb-pager-text` keep Previous/Next page and zoom controls on one row on phones (collapsing button labels visually below 520 px while preserving 44 px icon targets and `aria-label`s). Step separators (`.hb-step-sep`) hide below 520 px so wrapped step lines never start with a leading bar; signer rows (`.hb-srow`) stack actions onto a second line below 520 px so email addresses never squeeze.
- **Responsive PDF scaling & overlay `nowrap` exemption:** `.hb-pdf-stage` enforces `min-width: 0; max-width: 100%` with tighter mobile padding; `.hb-placed-field`, `.hb-placed-field .hb-fbox-label`, `.hb-placed-field .hb-icon`, `.hb-placed-field .hb-fbox-chip`, and `.hb-placed-field .hb-sig` scale proportionally via `--hb-pdf-scale`. `.hb-placed-field` and `.hb-placed-field .hb-fbox-label` are exempted in `tests/kit.test.ts` to use `white-space: nowrap; overflow: hidden;` because the overlay is a miniature visual picture of the PDF page; full wrapping field values live in the 44 px guided list below.
- `.hb-placed-field-content` clips both editors’ labels and chips inside the field bounds and gives the label space first. The selected send field’s resize handle sits outside that content clip.
- **Paper vs off-paper focus rings:** Rings drawn on white paper (`.hb-placed-field-selected`, `.hb-paper .hb-fbox-active`, `.hb-paper :focus-visible`, `.hb-pdf-page-box :focus-visible`) always use `--hb-color-paper-accent` (`#2447C2`, 7.62:1 on white paper in both themes). Rings drawn off paper (`.hb-fbox-active` on the dark card) use `--hb-color-focus` (`#8EA6F4` in dark mode, 7.56:1 on `#14181E`).
- `hb-placed-field-value` uses a dashed paper rule and paper ink in both themes for sender-filled text. In templates the field is selectable. Template signer fields use `hb-fbox-role` to fit the role name in the owner chip. The agreement editor's selected field reserves room for its resize handle beside the owner chip.
- **Mobile field editor palette:** Below 1080 px, `.hb-editor-canvas` renders first (`order: -1`) and `.hb-palette-mobile` folds the 10 field buttons into a collapsible `<details>` disclosure with a 2-column `.hb-palette-grid`.
- **Segmented control focus & active state:** `.hb-seg` avoids `overflow: hidden` so `.hb-seg-item:focus-visible` renders cleanly inside each segment; active segments use `--hb-color-accent-wash` + `--hb-color-accent` while inactive segments stay on `--hb-color-raised`.
  The underline marks the active segment, and every segment uses the same weight.
- **Clerk auth control edges:** The supported appearance slots give inputs, verification code cells and both social button layouts kit classes. In the auth card, the resting control shows the kit's solid 1 px edge at 3:1 or better in both themes. The resting rule removes Clerk's faint shadow and leaves its focus treatment available.
- **Wizard footer notices:** `.hb-foot-notice` spans the action group and aligns with its trailing edge. Review uses it to explain a disabled Send button.
- **Signature preview swash containment:** `.hb-sigpaper` uses wider horizontal padding and `overflow: hidden` with inline breathing room on `.hb-sig` so Allura's swashes stay inside the preview box. Allura supplies the Script style in the picker, document preview and PDF.
- **Footer rows and breadcrumbs.** Footer links and headings keep 44 px rows by default. Only `@media (hover: hover) and (pointer: fine)` tightens them to 28 px for a mouse (never below 24 px), and a column heading always takes its links' row height. Breadcrumb links use 44 px at every width.
- **Standalone prose links:** Add `hb-prose-link` to an `hb-link` for the same touch target on links such as the guide titles.
- **Phone-first signing primitives:** The progress meter can shrink and wrap so initials on every page of a long document never widen the viewport. `.hb-sign-shell`, `.hb-sign-subbar`, `.hb-sign-meter` / `.hb-sign-meter-seg` / `.hb-sign-meter-on`, `.hb-sample-ribbon`, `.hb-tag-dashed`, `.hb-sign-stage`, `.hb-sign-dim`, `.hb-sign-body`, `.hb-sign-page-card`, `.hb-sign-page-head`, `.hb-sign-fields-list`, `.hb-sign-field-item`, `.hb-sheet`, `.hb-sheet-head`, `.hb-details` / `.hb-details-body` / `.hb-bullets`, `.hb-bottombar-inner`, `.hb-done`, `.hb-sign-status-icon`, `.hb-done-order`, `.hb-tap-link`, `.hb-center`, `.hb-placed-field-interactive`.
- **Development email preview primitives:** `.hb-mail-shell`, `.hb-mail-controls`, `.hb-mail-frame` / `.hb-mail-frame-phone`, `.hb-mail-header`, `.hb-mail-from` / `.hb-mail-from-text`, `.hb-mail-signers`, `.hb-email-logo-lg`, `.hb-email-sent`, `.hb-code-block`.
- On narrow screens the email preview gives each selector label equal space and allows it to wrap. The header drops the development badge where the page introduction already identifies the preview.

### Documented departures from static artboards (Phase 1a)

1. **Signer page shows real width-fitted PDF pages with a synchronized 44 px field list below each page** (departure from the artboard's single-column HTML paper cards): scaling an A4 PDF page (`595.28 pt`) to a 390 px phone shrinks 32 pt fields to ~17 px tall, which would violate the 44 px hit-target floor if interactive controls lived exclusively on the scaled canvas. Showing the real PDF (with clickable scaled visual overlays) paired with 44 px `.hb-fbox` interactive controls below each page keeps real PDF fidelity and phone usability together.
2. The root layout renders `data-theme` from `inwitness-theme` in the first HTML. Without the cookie, the kit follows `prefers-color-scheme`. The switch remembers a choice for one year when it differs from the device palette and clears the cookie when switching back to it. The root already renders per request for the nonce CSP.

Accent tints:
- light: accent-wash hue 270 vs accent 266, 4 degrees off
- light: accent-fill hue 266 vs accent 266, 0 degrees off
- light: accent-hover hue 266 vs accent 266, 0 degrees off
- light: accent-fill-hover hue 266 vs accent 266, 0 degrees off
- light: paper-accent hue 266 vs accent 266, 0 degrees off
- light: focus hue 266 vs accent 266, 0 degrees off
- dark: accent-wash hue 267 vs accent 270, 3 degrees off
- dark: accent-fill hue 268 vs accent 270, 2 degrees off
- dark: accent-hover hue 271 vs accent 270, 0 degrees off
- dark: accent-fill-hover hue 267 vs accent 270, 3 degrees off
- dark: paper-accent hue 266 vs accent 270, 4 degrees off
- dark: focus hue 270 vs accent 270, 0 degrees off

The completion certificate uses A4 paper in both themes. Its embedded Source Serif 4 and Source Sans 3 carry the hierarchy and evidence, with the adopted kit signature face on each signer’s name. The PDF uses the kit’s light paper ink, muted ink, rules and accent. Tables repeat their columns across pages. The development mailbox uses the responsive `hb-mail-preview` frame for the actual email, with the mailbox controls outside the frame.

- `hb-checklist` and `hb-checklist-mark` show linked setup steps and their state on the first-run home. The check and the accessible status label identify completed steps.
- `hb-org-settings` places kit content inside Clerk’s organization window. `hb-usage-meter` uses the existing meter height and palette with native meter semantics.
- `hb-org-mark-image` fits the Clerk image into the organization mark, and `hb-org-identity` wraps company details in the signing header. The signing email uses the same compact identity in its own email-safe layout.

## Agent agreement preview

| Job | Screen | Question | Action |
|---|---|---|---|
| Read the agreement my agent wants to send | Signed-in agreement preview | Are these the pages and signing fields I want to send? | Review the pages, then confirm in chat |

The member frame uses the existing PDF stage and a roles and warnings column. The columns stack below the PDF on narrow screens. The expiry sits with the agreement title, and page navigation uses the kit's secondary buttons.

## Public launch and erasure surfaces

| Job | Screen | Question | Action |
|---|---|---|---|
| Decide whether to send agreements with Inwitness | Home | What do my team and my signers get? | Start free |
| Check the team's price and sending allowance | Home, Pricing | What does it cost and how much can we send? | Start free |
| Try the outside signer experience | Signing demo | What will my signer see and do? | Continue, then Next and Finish |
| Check that the demo used my signature and details | Signing demo Done | Can I download the copy I just filled in? | Download your demo copy |

- Landing bands alternate the existing background and surface tokens. Their contents share the public page width. The closing band uses ink in light mode and the accent wash in dark mode. The pricing card and signer panels use the kit card. Sending, proof and legal comparisons use open grids, with a top rule above the workspace capabilities.
- The proof section places the numbered certificate portrait beside the explanation on laptops and above it on phones. Its link opens the full-size artwork in the active theme.
- The demo reuses the signer frame, consent sheet, guided fields, signature dialog and Done layout. The sample ribbon stays visible during signing. The demo follows the current theme and omits the theme control so the visit writes no preference cookie.
- `hb-done-downloads` spaces download controls, helper copy and related links in both Done views. The demo puts the visitor's copy first and uses a secondary sign-up action. Its PDF uses the same white paper in both themes and marks every page as a demo.

- The landing hero shows the signed Fernhill Studio contract and its certificate. The hero fallback uses the first page from the completion certificate renderer with the same fictional agreement. Paper stays white in light and dark themes. The brand renderer combines the fallback preview with the light logo, the light paper and ink palette and Source Serif 4 in the social card.
- Public, authentication, member and signer footers share the Site navigation styling. The member footer flows below the page content inside its scroll region.
- Legal pages and the report form use the prose column. The delete confirmation uses the existing dialog and danger button. The final export and closure use the organization settings layout inside Clerk.

## Logo and icons

The MIT License covers the code and documentation. The Inwitness name and logo belong to HURYN Sp. z o.o. and MIT grants no rights to use them as marks. Truthful credit such as “based on Inwitness” is fine. Give a fork its own name and logo and avoid implying that it is the hosted service or has its endorsement.

The public, sign-in, sign-up and member headers use `hb-product-lockup` at every width. Its non-shrinking mark uses `--hb-product-mark` (28 px), with an 8 px gap and 18 px Inwitness Sans name at weight 600. The standalone wordmarks use outlines from `src/fonts/InwitnessSans-UI.woff2` at that weight. The mark keeps the original rounded-square and signature geometry. `--hb-brand-stroke` gives the white stroke enough weight to read at 16 px.

The completion certificate draws the light SVG's tile, signature stroke and wordmark paths as the issuer on the left. The painted mark is 20 pt tall. The represented organization keeps its name and optional logo on the right, and the footer carries the extractable issuer name.

| File | Use | Colour tokens |
|---|---|---|
| [`design/logo/mark.svg`](logo/mark.svg) | Mark source for app icons | Light `--hb-color-accent` and `--hb-color-on-accent` |
| [`design/logo/logo.svg`](logo/logo.svg) | Full logo for light backgrounds, the certificate letterhead and the share card | Light `--hb-color-accent`, `--hb-color-on-accent` and `--hb-color-ink` |
| [`design/logo/logo-dark.svg`](logo/logo-dark.svg) | Full logo for dark backgrounds | Dark `--hb-color-accent-fill`, `--hb-color-on-accent` and `--hb-color-ink` |
| [`src/app/icon.svg`](../src/app/icon.svg) | Browser SVG icon, copied from the mark | Light `--hb-color-accent` and `--hb-color-on-accent` |
| [`src/app/favicon.ico`](../src/app/favicon.ico) | Transparent 16, 32 and 48 px browser fallbacks | Mark colours |
| [`src/app/apple-icon.png`](../src/app/apple-icon.png) | Opaque 180 × 180 px Apple touch icon | Mark colours on `--hb-color-paper` |
| [`public/brand/`](../public/brand) | Stable SVG downloads, deterministic brand ZIP, 192 px manifest icon and 512 px maskable manifest icon | Mark and logo colours. The maskable PNG uses an opaque `--hb-color-paper` background and extra padding. |
| [`public/social-image.png`](../public/social-image.png) | 1200 × 630 px light share card | Light logo, `--hb-color-surface`, `--hb-color-topbar-line`, `--hb-color-ink` and the landing certificate artwork |
| [`src/lib/brand-colors.ts`](../src/lib/brand-colors.ts) | Colour literals for the manifest and the browser’s system-theme metadata | Light and dark `--hb-color-accent`, plus light `--hb-color-bg` for the manifest background |

The standalone SVGs mirror token values as literals. The live mark uses `--hb-color-accent-fill` and `--hb-color-on-accent` in both themes. When the mark changes, sync its geometry across the header and logo SVGs. Download the Fernhill sample PDF from `/dev/emails/certificate?reference=AGR-JW2K-684A` on local `next dev`, then run `node scripts/render-brand.mjs <sample.pdf>` from the checkout to regenerate the landing certificate, social card, icons and brand ZIP. Run the same command without the PDF to reuse the current landing image. The render uses local fonts and assets, lossless WebP for the certificate and fixed ZIP timestamps.

The product logo link in the public, member and sign-in headers opens the brand files on right-click, Shift+F10 or the Menu key. The native popover positions the kit’s menu at the pointer or under the logo, with arrow-key focus, Escape and outside dismissal. The copy result uses the menu’s status text.

## Signing progress and Done

The signing bottom bar has one full-width primary button and keeps the remaining-fields hint. **Next** opens the next unfilled required field and becomes **Finish** when every required field is ready. A polite status region announces the button label as it changes.

The outside signer sees one secondary sign-up action in an `hb-card hb-sign-offer` after finishing their own signature. Once everyone has signed, the downloads and completion email hint appear above the card.

### Filling fields on the document

| Signer’s job | Screen | Question | Action |
|---|---|---|---|
| Enter the details the sender requested | Signing document and phone sheet | What belongs in this field? | Next |

The desktop input occupies the existing PDF rectangle and uses the field’s base text size at the current page scale. A paper-accent tag above it names the field and whether it is required. The single-line input scrolls horizontally while typing. The saved text uses the existing PDF fit rules.

The phone sheet uses the signing breakpoint at 768 px and shares the bottom bar’s Next action and remaining count. The labelled region leaves the PDF scrollable. The highlighted field stays above the sheet, which follows the visual viewport’s keyboard inset. `--hb-sign-sheet-space` adds room to scroll the last fields into view. The sheet uses the theme’s raised surface and the kit input at the larger text size.

While the sheet is open, the page lists give way to a single focused input. The PDF’s `hb-sign-field-preview` shows the draft in paper ink on a light wash of the paper accent. Its tighter corners distinguish it from the editable control. The preview stays out of the accessibility tree because the sheet already identifies the field and value. Closing the sheet restores the touch-sized rows. On both the signer’s PDF and the field editor, the selected outline sits inside the field so it leaves printed labels clear even on a scaled page.

### Adopt your signature

| Signer’s job | Screen | Question | Action |
|---|---|---|---|
| Put my signature and initials on the assigned fields | Adopt your signature | How do I want my signature to look? | Adopt and sign |

The dialog uses the native kit dialog, a full-height phone sheet and the segmented tabs with roving focus. Draw comes first. The blank writing surfaces use white paper tokens in both themes and keep touch gestures inside each pad. Signers can draw anywhere in either pad. The signature pad height uses `--hb-sign-pad-h` on desktop and `--hb-sign-pad-phone-h` on phones, with `--hb-sign-pad-pair-h` and `--hb-sign-pad-initials-h` when two pads share a phone sheet. The sheet can scroll for shorter viewports. Clear belongs to its own pad, and the hint and screen-reader instructions name the available input methods.

The Type tab puts the initials below the name so both have the full preview width. The paper preview uses `--hb-sign-preview-ratio` and centers the actual glyph ink within its two boxes. Type requests the eligible styles from the server and loads the selected preview font. Change style starts loading the following face in the background. The preview box shows the existing loading copy until the selected outlines are ready. Inline typed stamps load their face and the proof-mark face, with legacy fallback faces loaded only when the text needs them. Typed and drawn PDF marks use the same paper ink.

### Handwriting font assets

The Type catalog starts with Allura. The legacy `script` ID also uses Allura, with the established fallback faces. The legacy `serif` and `print` IDs retain their existing faces. The server checks every character in the name and initials against each offered handwriting font’s character map.

| Style | Face | TTF bytes | Preview bytes | License file |
|---|---|---:|---:|---|
| `allura` | Allura | 246,632 | 87,104 | `OFL-allura.txt` |
| `great-vibes` | Great Vibes | 457,588 | 181,076 | `OFL-greatvibes.txt` |
| `dancing-script` | Dancing Script | 133,636 | 133,636 (TTF) | `OFL-dancingscript.txt` |
| `caveat` | Caveat | 403,648 | 182,384 | `OFL-caveat.txt` |
| `parisienne` | Parisienne | 61,248 | 31,168 | `OFL-parisienne.txt` |
| `alex-brush` | Alex Brush | 116,244 | 57,244 | `OFL-alexbrush.txt` |
| `sacramento` | Sacramento | 79,696 | 35,112 | `OFL-sacramento.txt` |
| `pinyon-script` | Pinyon Script | 151,412 | 63,300 | `OFL-pinyonscript.txt` |

The added SIL OFL files use upstream TTF bytes. The local WOFF2 packaging preserves the full character maps. TTF and license files live in `src/fonts` for the server and `public/fonts/v1` for browser PDF generation. The preview loads the corresponding WOFF2 locally where available and uses the original Dancing Script TTF. [Google Fonts source revision](https://github.com/google/fonts/tree/4662aa00aa3cbe69de11428b65ead922c2ab9683/ofl)
