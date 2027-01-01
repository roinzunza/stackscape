# How it works

Stackscape uses local static analysis. It reads the files every project already has.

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

The scanner skips symbolic links, dependencies, hidden directories other than `.github`, common secret filenames, binary-looking content and files larger than 768 KiB. It reads environment templates such as `.env.example`. The ignore list is independent of `.gitignore`. Untracked files may contribute evidence.

HTML includes the graph, source excerpts and a bundled viewer. Redaction handles common credential patterns and can miss custom formats. Review the map and its JSON before sharing.

## Performance

Each kind of shape uses an instanced mesh. Connections share a buffer and labels hide when they overlap. Systems with more than 500 components open with large groups folded.
