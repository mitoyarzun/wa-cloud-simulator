# Contributions

Patches are welcome. Open an issue or a pull request at
[github.com/mitoyarzun/wa-cloud-simulator](https://github.com/mitoyarzun/wa-cloud-simulator).

- The code is strict TypeScript. `npm test` builds it and runs the tests; `npm run typecheck` only checks the types.
  CI runs the two on each pull request.
- Run `npm test` before a pull request. Add a test for each change of behavior.
- Add no runtime dependency. The sandbox runs with Node only. TypeScript is a development dependency.
- Add a line to [CHANGELOG.md](CHANGELOG.md) for each change that a user can see. A new version number
  needs its own section there; a test checks it.
- For a change of a payload, give the address of the Meta page that shows it, and update [docs/COVERAGE.md](docs/COVERAGE.md).
- A capture from the real API that does not agree with the sandbox is a very useful report. Remove the phone
  numbers and the tokens first.

## Pictures and video of the documents

`scripts/capture-media.ts` (run it as `node dist/scripts/capture-media.js` after a build) makes the files in `docs/media` again after a change of the page. It needs Playwright
and ffmpeg, which are not dependencies of the package. The top of the script has the commands.
