# Security testing

What checks the site for security problems, how to run it, and what to do when
something is found. No test ever contacts the live site. They all run on a copy
of it, on your computer or GitHub's, with made-up records.

| Check | When it runs | What makes it fail |
|---|---|---|
| Who may call the API, and odd requests (`npm run test:api`) | Every pull request, and every night on `main`, in `Verify` | Any problem |
| Firestore and Storage rules, payments, texts (`npm run test:support`) | Every pull request, and every night on `main`, in `Verify` | Any problem |
| Blocked addresses, input checks, the list of routes (`npm run test:security`) | Every pull request, and every night on `main`, in `Verify` | Any problem |
| Random requests to the public API (`npm run test:api -- --fuzz`) | `API fuzz tests`: pull requests that change server code, Mondays, or by hand | Any problem |
| Secrets, risky code, known holes in packages | `Security`: every pull request, Mondays, or by hand | A secret, a Semgrep error, a high or critical hole |
| Headers, cookies and error pages | `ZAP baseline`: pull requests that change them, Mondays, or by hand | A rule marked `FAIL` in `.zap/rules.tsv` |

`Verify` and the secret and code scans of `Security` block a merge. The rest
doesn't, so look at a red mark there before you move on. The package check is
left out because a hole published today would stop every change, also the urgent
ones. The code scan gets its newest rules on every run, so it can also stop a
change that isn't the cause. [When a scan stops a merge](#when-a-scan-stops-a-merge)
says what to do.

## What the API tests do

The built site runs on `127.0.0.1` with the Firebase emulators.
`tests/api/offline.mjs` cuts it off from the internet: Stripe, the federal mover
data and the address search get made-up answers, and every other address is
refused. So a test can't take a payment, send a message or touch a real record,
and Cloudflare is not involved.

1. **Who may call what.** `tests/api/routes.mjs` lists every route and who may
   use it. Strangers, broken sign-ins and every kind of account that is not on a
   route's list must be turned away.
2. **Odd requests.** `tests/api/requests.mjs` has a working request for every
   action that customers, movers, agents and sales staff use. Each must work as
   it is. Then every value in it is replaced by one the route doesn't expect:
   the wrong type, very long text, half an emoji, a date that doesn't exist. None
   may cause a server error or show something internal.
3. **Random requests.** [Schemathesis](https://schemathesis.readthedocs.io)
   makes up thousands of requests to the public routes from
   `tests/api/public-api.yaml`, and compares every answer with that description.

## Run them on your computer

You need Node from `.nvmrc` and Java 21. Build again after every change.

```sh
npm ci
NEXT_PUBLIC_USE_FIREBASE_EMULATORS=true GCLOUD_PROJECT=demo-wsm npm run build
npm run test:api
```

That starts the emulators and takes about a minute. These go after
`npm run test:api --`:

| Option | What it does |
|---|---|
| `--only 'POST /api/support'` | Tests only this route. Can be repeated. |
| `--fuzz` | Also sends random requests to the public routes. |
| `--seconds 300` | For how long. The default is 60. |
| `--seed 7` | Which ones. The same seed makes up the same requests again; a slower computer gets through fewer. |

The random part needs Schemathesis, with Python 3.12 or newer:

```sh
python3 -m venv ~/.schemathesis
~/.schemathesis/bin/pip install --require-hashes --only-binary :all: -r tests/api/requirements.txt
export PATH="$HOME/.schemathesis/bin:$PATH"
```

`npm run test:api -- --self-test` tests the tests: on a server with one of every
fault they must fail and report each kind. It needs Schemathesis, but no build
and no emulators.

On GitHub, open **Actions → API fuzz tests → Run workflow**. A manual or weekly
run sends random requests for ten minutes, with a new seed each time. Pull
requests get one minute and always seed 1, so a failure there most likely comes
from the change.

## Read the report

`api-report/report.md` and `report.json` list each problem with its route, how
serious it is, what to do about it and the command that repeats it. On GitHub
the report is on the page of the run, and attached to it for 14 days.

- **Critical:** a route lets in someone it should turn away.
- **High:** an answer shows something internal.
- **Medium:** a request causes a server error.
- **Low:** a request that should work is refused, or an answer doesn't fit
  `public-api.yaml`.

The repository is public, and so are its reports. On GitHub they leave out the
request that shows the problem. Run the command from the report on your own
computer to see it. There you also get `server.log`, with the reason for each
server error, and `schemathesis.txt`, with the random requests and their
answers. Keep those two to yourself.

## When something is found

1. Repeat it with the command from the report.
2. Fix the route. If the request was a random one, add it to `requests.mjs`, so
   `Verify` catches it from now on. If the route is right and its description is
   not, correct `public-api.yaml` instead.
3. If someone could abuse it, don't describe it in an issue, commit or pull
   request until the fix is live.

None of these findings is on an accepted list, so every problem fails the run.
To accept a finding of the random tests, turn off that check for that route in
`tests/api/schemathesis.toml` and say why. The other tests can't be told to
accept something: fix the route, or its entry if the new behavior is right.

## When a scan stops a merge

**Secret scan.** It reads the commits of the pull request and of `main`, also
older versions of a file, so taking the text out again is not enough. To see what
it found, check out the branch and run `gitleaks git --redact -v --log-opts=HEAD`.

- If it is a real password or key, replace it where it was issued, right away.
  Everything pushed here is public.
- Then, or if it only looks like one, add its `Fingerprint` to `.gitleaksignore`
  with a comment that says why.

**Code scan.** The log of the failed run shows the rule and the line. Fix the
code. If the rule is wrong there, add `// nosemgrep: <rule>` to the end of that
line, and say why in the pull request.

## When you add a route

- List it in `routes.mjs` with who may call it. `npm run test:security` fails
  until you do.
- If anyone may call it, describe it in `public-api.yaml`.
- If people outside the office use it, add a working request to `requests.mjs`,
  and the records it needs to `fixtures.mjs`.
- If it calls a new outside service, give that a made-up answer in `offline.mjs`.

## What is not covered

- **Admin pages.** Who may use them is tested, and so are broken requests, but
  not every value of every action.
- **Signed messages from Stripe, Twilio and Amazon.** Here they are only sent
  without a valid signature. `npm run test:support` tests signed ones.
- **Too many requests.** Each test request comes from another visitor. The
  limits have their own tests in `tests/rate-limit.test.mjs`.
- **Reading the database straight from a browser.** The rules tests cover that.
- **RESTler.** Microsoft's API fuzzer is good at chains, where one request needs
  the ID that another one created. Our public routes have almost none, the rest
  need a Firebase sign-in, and it has to be built from source. Schemathesis does
  the same job for these routes with one pinned install.

Known and not fixed: text that is too long gets cut, and when the cut goes
through an emoji the request fails with a server error. Nothing is saved, and
sending it again with one letter less works.

## Troubleshooting

| Message | What to do |
|---|---|
| `Run this through firebase emulators:exec` | The tests only run with emulators on your own computer, and one of them is set to another address. Open a new terminal and try again. |
| `Local test server did not start` | Run `npm run build` first. |
| `Schemathesis is not installed` | Install it as shown above, and set `PATH` in the same terminal. |
| `Schemathesis could not test everything` | The site stopped answering, or a request took over 20 seconds. The end of `server.log` says why. |
| `The tests should have failed on the broken server` | The tests no longer notice that kind of problem. Fix them before you trust a green run. |
| A port is taken | Another test run is still going. Wait for it, or stop it. |

## Cost

Everything here is free: the tools are open source, and GitHub doesn't charge
public repositories for its standard machines. Every job has a time limit, only
reads the repository, gets no passwords or keys, and stops when a newer one for
the same branch starts.
