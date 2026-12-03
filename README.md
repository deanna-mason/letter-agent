# Letter approval agent

**An AI agent that reviews historical letters for publication. It decides the clear cases itself and sends a person only the ones it isn't sure about, with the worrying passage highlighted.**

![The agent's review screen: Gilbert White's 1771 letter about owls hooting in different musical keys, with the score that made the agent ask, the passages behind it, and the letter with those passages highlighted](docs/screenshots/review-screen.png)

*A letter waiting on me: Gilbert White writing to a friend in 1771 about owls hooting in different musical keys. The agent asked because one check scored just under my line.* ▶ [Watch a 4-minute video about Humanym and this agent](https://youtu.be/xXavH_MrXtQ)

I built this for [Humanym](https://humanym.com), a letter-writing app I co-founded. Humanym keeps a collection of historical letters, so someone who writes a letter can get one from history while they wait for a real reply. We also publish those letters on our website, so people can find Humanym through search.

Before a letter goes on the site, someone has to check it. Is it in the public domain? Is it really by the person named on it? Is it actually a letter, not a speech or a book chapter? Could anything in it offend a reader? That someone was me, reading every letter by hand, and more than a thousand were waiting.

This agent does that reading first. It rejects letters that clearly break the rules, picks the ones that clearly pass, and asks me only about the rest. In trials on letters I had already marked, it decided about 8 in 10 without me. The site went from 51 letters I had checked by hand to 322.

## What it does

1. **Checks the facts in code.** The writer died before 1900, the printed edition is from before 1931, the writer isn't excluded, and the letter isn't a duplicate. A failed fact rejects the letter before any model reads it.
2. **Reads the whole letter.** Claude finds quotes for and against each rule. Code drops any quote that isn't really in the letter.
3. **Judges it with small yes/no questions.** Jev, TypeSafe AI's typed-decision model, answers 16 questions about the letter (rules it could break, quality checks and a warning), each with a probability. My thresholds turn those answers into a lane: **reject**, **pick** or **ask me**.
4. **Asks me when it isn't sure.** The letter waits as a card, with the rule, the probability and the passage highlighted. My answer goes back into the agent and it carries on.
5. **Keeps the best.** It picks the best 15 letters between any two people, so the collection has range.

It never publishes anything itself. It proposes publish and reject marks, with the reasons for each.

In Humanym, these questions also show up in the review console I already use. Here are Jev's full answers for a letter it picked on its own, Robert Louis Stevenson writing to his mother in 1868. Every rule is near zero, and every quality check passes with a quote from the letter. The tick marks are my thresholds.

![Jev's answers for the Stevenson letter: the rules near zero, and four quality checks passing with quotes from the letter](docs/screenshots/stevenson-rules.png)

## How it works

![The writer graph, the letter graph and the picking step, with which nodes are code, which use Claude, which use Jev, and where the reviewer answers](docs/graph.svg)

It's built with **LangGraph.js**: two graphs that share one SQLite checkpointer.

- **The writer graph** runs once per writer. Claude looks the writer up on Wikipedia, and Jev rules the writer fine, out or unsure. Unsure writers come to me.
- **The letter graph** runs once per letter: the fact checks, Claude's read, Jev's judgment, and a LangGraph `interrupt()` when it needs me. My answer resumes the graph.
- **The picking step** runs after each batch.

The rules are plain text in [`rules/letters-rules.yaml`](rules/letters-rules.yaml), and the thresholds are in [`rules/settings.json`](rules/settings.json). Every decision records which rules and settings it used.

## Key decisions

- **Many small questions instead of one big "approve?"** A single score can't say why. Narrow questions, each with a quote, show exactly which rule a letter is near and where.
- **Asking is cheap, and publishing a bad letter is not.** So a rule asks me at a low probability and rejects only at a high one. When in doubt, it asks.
- **Code checks the model's work.** Quotes are checked against the letter, and the fact rules are plain code, never a model's guess.
- **Tuning without re-reading.** Jev's answers are saved, so when I change a threshold, the waiting letters are re-sorted in seconds with no model calls.
- **When a model is down, it decides nothing.** A failed call leaves the letter undecided, and repeated failures stop the batch.

## How I built it

Claude Code and I built this together over many sessions, starting from a written spec and plan. Claude proposed options, and I chose, redirected, or asked again when something wasn't right. Every change was reviewed and tested before it was merged.

I decided what this agent had to do and why. I wrote every rule in my own words, with my own examples of what is fine and what isn't. I made it strict on purpose, so when it is in doubt it asks me. Before it could publish letters I hadn't read, I set a trust test: it had to approve none of a set of letters I had marked not fine. It failed the first time and passed the second. Getting the rules right took many rounds of tweaking and testing. I reworded rules, split broad ones into narrower questions and adjusted thresholds. After each change, I tested it against letters I had already marked to see how often the agent agreed with me, and I read the letters behind the numbers before deciding what to change next. My own wording moved more letters than any threshold did. Every round is in [the tuning log](docs/iterations.md).

Claude Code wrote most of the code, the tests and the trial tools. I built the core of the graph myself, typing it in one piece at a time while Claude walked me through each part.

This agent is one part of a larger pipeline I designed for Humanym's letters, which also finds letters in public-domain books every night and formats them for the site. The rest of that pipeline is in Humanym's private code. In this public copy, the rules are a sample, and the letters are eight real public-domain letters from Project Gutenberg.

## Running it

**See the interface, with no setup** (Node 20.6 or newer):

```
npm install
npm run preview
```

Then open http://localhost:4007 to see sample cards, with no models or keys needed.

**Run the real agent on the sample letters.** You need the [Claude Code CLI](https://docs.claude.com/en/docs/claude-code) logged in and a TypeSafe AI API key for Jev.

1. Copy `.env.example` to `.env` and set `TYPESAFE_API_KEY`.
2. Run `npm run import:sample` to load the eight letters in [`examples/sample-export/`](examples/sample-export/).
3. Run `npm start` and open http://localhost:4006. Start a writer batch, then a letter batch. Questions show up under **Waiting on you**.

The API, including one ask-and-resume round trip, is in [`docs/postman/`](docs/postman/).

## Tests

```
npm test
```

There are **257 tests**, and they run in about 2 seconds. Claude, Jev and Wikipedia are replaced by fakes, so no keys or letter data are needed. CI runs them on every push.

## Credits

- **Jev** by TypeSafe AI makes every judgment. **Claude** reads the letters and researches the writers. Writer research uses **Wikipedia**.
- The sample letters and the preview letters are public domain, transcribed by [Project Gutenberg](https://www.gutenberg.org/) from editions printed before 1931. Sources are listed in [`examples/sample-export/README.md`](examples/sample-export/README.md). The letters in the screenshots are Stevenson to his mother (Gutenberg #622) and Gilbert White's *Natural History of Selborne* (#1408).

## License

MIT (see [LICENSE](LICENSE)).
