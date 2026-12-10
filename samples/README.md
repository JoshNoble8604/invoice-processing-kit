# Sample invoices

16 synthetic vendor documents for testing the invoice-processing solution end to end: OCR, field extraction, then the review rules. Each one is built to produce one particular outcome.

Everything in them is invented. That covers companies, people, addresses, phone numbers (UK drama range, US 555-01xx), `.example` email domains, sort codes in the unallocated `99-` range, account numbers, and VAT numbers in HMRC's `GB999` test range. Every page carries a "synthetic sample" footer.

## Before you upload

1. **Set `own_company_names` to include `Northwind Traders Ltd`.** Every sample is billed to the fictional customer Northwind Traders Ltd. Without it, every sample is held as addressed to another company, and sample 11 is not caught. For the real deployment, change `own_company_names` back to your own legal and trading names. To have the samples billed to your company instead, edit `NORTHWIND` and `V.northwind` in `generate/generate.js` and rebuild.
2. Keep the default auto-approve limits (GBP 7,500, USD 10,000, EUR 8,500). Every sample is under them.
3. **Upload in file-name order, 01 to 16.** Four cases are checked against documents already on file, so their originals have to arrive first:

   | Upload this | after this | Extra step |
   |---|---|---|
   | 13 (duplicate) | 01 | none |
   | 14 (changed bank details) | 05 | **Approve 05 in the review queue before uploading 14.** Bank details only count once a person has approved them. If 05 is still pending, 14 is held as `NEW_BANK_DETAILS` instead of `BANK_DETAILS_CHANGED`. |
   | 15 (credit note) | 02 | none |
   | 16 (already paid) | 12 (receipt) | none |

## Expected outcomes

"Pass" means the document is auto-approved. "Filed" means it is recorded but not queued for payment. "Hold" means it goes to needs-review with the code shown.

**New vendors wait for a person first.** On a fresh install no vendor has had anything approved, so every bill here is also held as `NEW_VENDOR` the first time its vendor is seen (except 05 and 07, whose `NEW_BANK_DETAILS` hold already covers it). The table shows the outcome once a vendor is known. To see a "Pass" sample pass, approve that vendor's first bill in the queue, then upload another bill from them (13 after approving 01 is held only as a duplicate). Receipts (12) and credit notes (15) are not held for this. 16 (already paid) is held as `ALREADY_PAID`, plus `NEW_VENDOR` because the vendor's receipt (12) is not an approved bill.

| # | File | What it tests | Expected outcome |
|---|---|---|---|
| 01 | `01_brightwater_BW-10482.pdf` | Clean single-page GBP invoice. Lines, subtotal, VAT and total all agree. Net 30 matches the due date. No bank details printed (paid by card). | **Pass** |
| 02 | `02_larkspur_LFS-26-1184_multipage.pdf` | Clean 3-page invoice with 64 line items. Some descriptions wrap onto two lines, and the table header repeats on each continuation page. Totals are on page 3. Paid by direct debit. | **Pass** |
| 03 | `03_quillfeather_QF-2026-0917_USD.pdf` | USD invoice from a US vendor to a UK customer. US date style ("October 1, 2026"), no sales tax, `$` on every line. | **Pass** (currency USD) |
| 04 | `04_tulpenveld_2026-0388_EUR.pdf` | EUR invoice from a Dutch vendor. Labels are bilingual and VAT is 0% under the reverse charge. Dates are printed `08-10-2026` / `07-11-2026`, which could be read either way round; Net 30 shows the day comes first. | **Pass** (currency EUR, no date warning) |
| 05 | `05_harrowgate_HC-2041.pdf` | Courier invoice in an all-caps, monospaced style that prints full bank details. This is the first time the vendor has sent bank details. | **Hold: `NEW_BANK_DETAILS`**. Approve it before uploading 14. |
| 06 | `06_kingfisher_KCE-5521_does_not_add_up.pdf` | The lines add up to £1,180.00 but the printed subtotal is £1,280.00. VAT and total follow the wrong subtotal. | **Hold: `DOES_NOT_ADD_UP`** on subtotal (`SUSPECTED_MISREAD` if the figures were read with low confidence) |
| 07 | `07_fernhill_FCC-0763_no_bank_name.pdf` | BACS details give an account number and sort code but no bank name. | **Hold: `MISSING_REQUIRED` (bank_name)**, plus `NEW_BANK_DETAILS` |
| 08 | `08_ashdown_no_invoice_number.pdf` | No invoice number and no due date. The terms are written as "30 days from invoice date". | **Hold: `MISSING_REQUIRED` (invoice_number)**. A missing due date is not a hold on its own. |
| 09 | `09_millbrook_MJ-4418_scanned.pdf` | Scanned-looking image: a 150 dpi greyscale image with **no text layer**, rotated 1.4°, with paper tint, uneven lighting, scanner-edge shadow, noise and dust. It exercises OCR. | **Pass** once OCR reads it. A local Tesseract test read every field correctly. If your OCR reads a key field with low confidence, it is held for low read confidence instead. |
| 10 | `10_pemberton_PPS-30215_billed_to_other_company.pdf` | Billed to a different company (Oakhurst Logistics Ltd), not Northwind. | **Hold: `BILLED_TO_OTHER_COMPANY`** (needs step 1 above) |
| 11 | `11_northwind_NWT-S-22914_own_sales_invoice.pdf` | Northwind's own sales invoice to its customer, sent to AP by mistake. The vendor is the customer's own company. | **Hold: `VENDOR_IS_CUSTOMER`** (needs step 1 above) |
| 12 | `12_saltmarsh_RCPT-55810_receipt.pdf` | Payment receipt with a PAID stamp, for invoice SC-3310. Balance due £0.00. | **Filed** (a receipt, not payable) |
| 13 | `13_brightwater_BW-10482_resent_copy.pdf` | Exact copy of 01 under a different file name: same vendor, number and amount. | **Hold: `DUPLICATE_INVOICE`** |
| 14 | `14_harrowgate_HC-2077_new_bank_details.pdf` | Later invoice from the vendor in 05, with "our bank details have changed" and a different bank, sort code and account. | **Hold: `BANK_DETAILS_CHANGED`** (`NEW_BANK_DETAILS` if 05 was not approved) |
| 15 | `15_larkspur_CN-26-0091_credit_note.pdf` | Credit note for £300.24 against invoice LFS-26-1184 (02). | **Filed** (a credit note, not payable). Warning: credits LFS-26-1184, and £4,879.44 is still owed after the credit. |
| 16 | `16_saltmarsh_SC-3310_already_paid.pdf` | A normal-looking invoice whose receipt (12) is already on file. | **Hold: `ALREADY_PAID`** |

These outcomes (apart from the `NEW_VENDOR` holds described above) were confirmed by running the `validateInvoice` and `applyPriorFindings` rules on the fields each PDF prints, uploaded in this order with 05 approved. The OCR and LLM steps themselves were not run.

## Notes

1. **Who the invoice is addressed to.** Two rules use `own_company_names`. `VENDOR_IS_CUSTOMER` fires when the vendor is the bill-to company or one of your own names (sample 11). `BILLED_TO_OTHER_COMPANY` fires when the bill-to names a company that is none of your own names (sample 10). A bill-to that is only a person or an email is not judged.
2. **Credit note sign.** Sample 15 prints every amount as a positive number. It is filed cleanly as long as the extraction uses one sign throughout. If the total were extracted as negative while the lines and subtotal stayed positive, it would also be held as `DOES_NOT_ADD_UP`.
3. **The duplicate is byte-identical to 01.** If your intake drops identical files before validation, 13 will never reach the rules. To test the rule rather than the intake, re-save 13 through any PDF tool so its bytes change.
4. 05 and 07 print bank details and are held as `NEW_BANK_DETAILS`. That is by design: a vendor's first bank details are always confirmed by a person.

## Rebuilding

```
cd generate
npm install      # installs pdf-lib 1.17.1
node generate.js
```

You also need poppler's `pdftoppm` on the PATH for the scanned sample (`brew install poppler` or `apt install poppler-utils`). All the documents are defined in the `SET` array in `generate/generate.js`.
