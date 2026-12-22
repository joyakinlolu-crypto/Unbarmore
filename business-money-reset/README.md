# The 7-Day Business Money Reset — separate website

A separate Next.js app in this repository folder. It does not alter Unbarmore's existing web app or bot. Deploy this folder as the Vercel project root.

## Current product price
₦2,490 one-time payment (Paystack amount: 249000 kobo).

## Local setup
```bash
cd business-money-reset
npm install
cp .env.example .env.local
npm run dev
```

## Paystack
- Create a Paystack account / use the intended business account.
- Set `PAYSTACK_SECRET_KEY` in Vercel environment variables (server-only; never use a NEXT_PUBLIC_ prefix).
- Checkout initializes a ₦2,490 NGN transaction on the server and returns the buyer to `/payment-success`.
- The verification endpoint independently verifies the reference with Paystack and checks successful status, exact amount, currency and product metadata before generating a 30-minute signed download link.
- A success-page redirect alone never grants access. The buyer's transaction is verified server-side.

## Secure file delivery
Create a **private** Supabase Storage bucket named `business-money-reset`. Upload the final buyer ZIP to `buyer-package/business-money-reset.zip` (or configure the exact path in `PRODUCT_ZIP_PATH`). Add `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_BUCKET` and `PRODUCT_ZIP_PATH` in Vercel. The service-role key is server-only. Do not make the bucket public.

## Deploy
In Vercel, import the existing GitHub repository and set Root Directory to `business-money-reset`. Use Node 20+. Set `NEXT_PUBLIC_SITE_URL` to the final site origin, e.g. `https://reset.unbarmore.com`. Configure the DNS record for that subdomain only after the Vercel project is ready. Do not change the existing `unbarmore.com` or `app.unbarmore.com` projects.

## Still required before launch
- Upload the final, QA-approved ZIP to the private bucket.
- Add live Paystack secret in Vercel; test with Paystack test keys first.
- Test successful payment, failed/cancelled payment, wrong amount/currency, repeated verification, expired link and mobile download.
- Add real support contact details and privacy/terms pages.
- Configure and test delivery recovery. Current buyer can re-run verification using the payment reference; link is newly generated after each successful verification.
- Confirm current Paystack fees and any applicable tax/legal requirements before publishing.

Never commit live API keys, Supabase service-role keys, passwords or customer data.