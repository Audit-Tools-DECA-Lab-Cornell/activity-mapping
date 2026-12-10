# SOPLAY draft for review

[Open the local form definition](../../../contracts/forms/soplay-draft-v1.json). It follows the standard SOPLAY recipe in Form Library rows 65–74 of Janet’s December 3 workbook, `Behavior Mapping Variable Library - updated 12:03:26.xlsx`. Each submission describes one scan of one target area.

| Workbook entry | Draft representation |
| --- | --- |
| Observation setup, rows 279–283 | Reliability, Fahrenheit temperature, period, manual 24-hour start time, and target area code. The period options retain `BS`, `R`, and `AS`. |
| Area conditions, rows 284–289 | Five explicit yes/no answers. When the area is inaccessible, the draft skips the other conditions and activity questions. |
| Activity counts, rows 290–297 | Six integer fields with values from 0 to 999. Zero records an observed count of zero. |
| Predominant activity, rows 298–324 | An age-group selector chooses the younger or older list. Both lists use the same `activity_type` column. Option keys such as `younger_11` and `older_11` retain the workbook number and keep the two meanings distinct. Each list’s Other category opens a description. |
| SOPLAY-SN, rows 325–327 | Shade and nature are pending Janet’s confirmation and are absent from the answer schema. |

Before publication, confirm how the target area maps to the app’s zones, how to choose the activity list for mixed-age groups, and whether the research export needs predominant activity separately for girls and boys. The draft uses the workbook’s terminology and period codes. The published SOPLAY protocol uses walking and very active categories and records the predominant activity for each group. [SOPLAY protocol](https://www.drjimsallis.com/_files/ugd/a56315_1883cc3e2fde4fc791452fbf0222c784.pdf)

The `exportColumn` values follow the app’s question-ID convention. The field codes and workbook cell references tie each answer back to the source. Confirm presentation of the original spreadsheet headers before producing a research export.

Janet’s separate `Shade1` to `Climate3` change in Standard Long Form and the standalone `SOPLAY-PA` variable are outside this form recipe. The draft lives in the repository for local review.
