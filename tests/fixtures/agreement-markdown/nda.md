---
title: Mutual NDA
paper: letter
signing_order: true
roles:
  - { id: discloser, label: Disclosing party }
  - { id: recipient, label: Receiving party }
  - { id: counsel, label: Counsel, kind: copy }
variables:
  effective_date: { label: Effective date }
  special_terms: { label: Special terms, multiline: true, required: false, default: "" }
---

# Mutual Non-Disclosure Agreement

This Agreement is effective **{{effective_date}}**.

{{special_terms}}

1. Keep the disclosed information confidential.
2. Use it solely to evaluate the project.

> See the [project brief](https://example.test/brief).

[[page-break]]

:::keep-together
| Disclosing party | Receiving party |
|---|---|
| [[signature role=discloser id=studio-signature]] | [[signature role=recipient]] |
| [[full_name role=discloser]] | [[full_name role=recipient]] |
| [[date_signed role=discloser size=sm]] | [[date_signed role=recipient size=sm]] |
:::
