# Design

A skill is a small manual that an agent reads. So the app is a shelf of manuals.

## The idea

| What you see | What it means |
|---|---|
| Colour of a spine | The source it came from. Each source keeps its colour |
| Height and thickness | How long the instructions are, so how much an agent has to read |
| The lowest board | A context window of 200k tokens, to scale. The coloured part is what these skills would fill |
| Yellow ribbon | There is an update |
| Dashed outline, no colour | Added by hand, or not installed yet |

Opening a skill grows its spine into a full-width cover. Installing one from Discover gives it its colour.

The shelf is a picture of the list beside it. Everything on it is also in the list, in words, so keyboards and screen
readers use the list and skip the shelf.

## Rules

1. **Colour always means something.** Cloth colours are sources, yellow is an update, red is removal, failure or high risk, green is
   new text in a comparison. The
   rest of the interface is grey, highlighted code included. Never use a cloth colour for a button.
2. **Loud where it counts.** The shelf, the cover, and the numbers above the shelf: what the skills cost, and how many are
   rated high risk. They come first, because a big shelf pushes everything else off the screen. The list and forms stay quiet.
3. **Two typefaces.** Sofia Sans Extra Condensed for spines, covers, titles and big numbers, because skill names are long and
   spines are narrow. Onest for everything else. Both have Cyrillic.
4. **Motion only answers a click.** A spine becomes its cover, and lifts under the pointer. Both are off with reduced motion.
5. **Say what happens.** "Update 3 skills", then "Updated 3 skills". Sentence case, no jargon.

## Logo

"yaass" gets louder as you read it: the letters of the display face, each taller than the one before. In the README every
letter has its own colour, like spines on the shelf. In the app it is grey, because of rule 1. One file:
`src/web/logo.svg`.

## Tokens

They live at the top of `src/web/style.css`. Light and dark share the cloth colours and swap the greys.

| Token | Light | Dark | Use |
|---|---|---|---|
| `--bg` | `#ffffff` | `#1f1f1f` | Page, list |
| `--wall` | `#ececec` | `#2b2b2b` | Behind the shelf, code blocks |
| `--text` | `#161616` | `#f2f2f2` | Text, shelf board, main button |
| `--text-muted` | `#595959` | `#b0b0b0` | Second line of text |
| `--ribbon` | `#ffd21f` | `#ffd21f` | Updates |
| `--danger` | `#b3261e` | `#ff9b8f` | Remove, errors |
| `--added` | `#17693a` | `#7fd6a0` | What an update adds |
| `--cloth` | seven colours | the same | Sources, in the order first seen |

## References

Looked up on Mobbin before drawing anything:

- [Stripe Workbench](https://mobbin.com/screens/08b2d2f2-c1ca-44b5-a2e3-4ff355bb0e79): dense list on the left, facts and
  full content on the right. Kept.
- [Figma, agent skills](https://mobbin.com/screens/3678da8e-6093-4544-8a6a-ec778f6f4e86): shows a skill's whole
  instructions, not a summary. Kept.
- [Tines](https://mobbin.com/screens/4dfb85c6-2603-4587-aa3b-ae572baea5dd) and
  [incident.io](https://mobbin.com/screens/907900ee-1dca-4726-ae50-9e043eecfbe4): key hints on screen. Kept, in the header.
- [Mailchimp](https://mobbin.com/screens/044ae81c-c04b-48de-a266-a9d07f1dcb75) and
  [Base44](https://mobbin.com/screens/2cf3dbaf-83c7-420a-a1d7-7488578ebdd9): grids of logo cards. Not used: skills have
  no logos, and a card grid hides how much each one costs to read.
