# How it works

stackscape doesn't use AI (unless you pass `--ai`) and doesn't need a design doc. It reads the files every project already has.

```
your repo  >  walk  >  find units  >  find where they run  >  read code  >  merge  >  graph.json  >  map
```

1. **Walk** the repo once, skipping dependencies, build output, images and lockfiles.
2. **Find units.** Every folder with a manifest is a unit. Its dependencies say what it is: `express`, `fastapi`, Spring Boot or Rails means a server, `expo` or Flutter means a mobile app.
3. **Find where they run** from deploy config and infrastructure code: compose files, Kubernetes, Helm, Terraform, CloudFormation, CDK, Pulumi, `railway.json`, `wrangler.toml`, `vercel.json` and others.
4. **Read the code** line by line for three kinds of clue:
   - **environment variable names:** `DATABASE_URL` means a database, `STRIPE_SECRET_KEY` means Stripe
   - **URLs:** `https://api.easypost.com` means EasyPost; your own `*.up.railway.app` URL means a call to your Railway service
   - **routes:** `/stripe/webhooks` means Stripe calls in

   A built-in catalog of libraries, variable patterns and hostnames turns these clues into named services.
5. **Merge** duplicates (the Postgres your ORM uses is the Postgres in docker-compose), match `api.example.com` to the service behind it, and keep the evidence for everything.

## Privacy

Everything runs locally. Values that look like secrets are masked, and real secret files (`.env`, `Secrets.xcconfig`) are never read. The map is a single HTML file with the graph inside it.

## Performance

Each kind of shape is one instanced mesh, all connections share one buffer, and labels hide when they'd overlap. On a 3,000-component test system with every group open, the map stays at 60 frames per second. Systems with more than 500 components open with large groups folded.
