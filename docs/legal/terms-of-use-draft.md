# Cinderpaw Terms of Use (DRAFT, not in force)

> Status: drafted 27 Nov 2026 because the licence of the scan reader (Indra OCR, section 4 below) requires its
> use restrictions to be part of an agreement with every user, and Cinderpaw had no terms at all (the site has
> only /privacy). Before release: Darius reviews it, a lawyer checks it, then it goes to cinderpaw.dev/terms and
> is linked from the app (Settings, About; the last onboarding card). Not legal advice.

## 1. Who we are

Cinderpaw is made by BLOOM VENTURES S.R.L., Cluj-Napoca, Romania. Contact: bloommediacorporation@gmail.com.

## 2. The software

Cinderpaw's own code is open source under the Apache License 2.0 (`LICENSE`). These terms do not take away any
right that licence gives you over our code. They add the conditions that come with the third-party models and
services some features use, which we are required to pass on to you.

## 3. Third-party models and services

Some features run models or call services made by others, each under its own licence or terms. Using such a
feature means you accept those terms too. They are listed in `THIRD-PARTY-NOTICES.md`.

## 4. Reading scanned PDFs (Indra OCR by Datalab)

When Cinderpaw reads a scanned PDF, it downloads (once) and runs Datalab's Indra OCR model weights, version 1.1,
on your computer. The weights are licensed by Datalab under a modified OpenRAIL-M licence, copied in
`third_party/indra-ocr-v1.1/LICENSE`. By using this feature you agree to its use restrictions. In particular,
except for personal use or research, you may not use it:

- if you, your employer or the organisation you are affiliated with had more than USD 20,000,000 of gross revenue
  in the prior year; or
- if that organisation has raised more than USD 20,000,000 in total equity or debt funding.

You may not use it at all if that organisation provides a product or service that competes with a product or
service of Datalab or its affiliates, or in any way that breaks the law or infringes anyone's rights. If one of
these applies to you, do not use the feature, or obtain a licence from Datalab (https://www.datalab.to/).

## 5. What the agent produces

Cinderpaw and its teammates can be wrong. Text read from a scan can contain wrong letters. Check anything that
matters (amounts, dates, legal or medical points) before you act on it.

## 6. No warranty

Cinderpaw is provided "as is", without warranty of any kind, to the extent the law allows.

## 7. Changes

We will say in the app and on cinderpaw.dev when these terms change.

---

Open before this can be published:
- A way to turn scan reading off (needed by anyone section 4 excludes). Today it runs whenever a PDF has no text.
- The person must see and accept these terms somewhere (onboarding), or the restrictions are not "enforceable".
