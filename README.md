# Fontix

ספריית פונטים עברית ל-Windows, בסגנון NexusFont עם מעטפת של Adobe.

## מה יש
- רשימה ואריחים, השוואה, מפת תווים, טקסטים מוכנים לדוגמה
- התקנה והסרה בלי הרשאות מנהל (התקנה למשתמש), עם גיבוי של כל פונט שמוסר
- סינון עברית, בדיקת עברית מלאה (אותיות, סופיות, ניקוד, גרשיים, מקף), סינון לפי שפות
- סיווג אוטומטי: סנס, סריף, כתב יד, תצוגה, קומיקס, מונוספייס, גותי. תיקון ידני מלמד את Fontix
- העתקת שם: משפחה, מלא, PostScript, עברי, CSS, נתיב (Ctrl+C, לחיצה ימנית, כפתור)
- חיפוש מהיר מכל מקום: Ctrl+Alt+F
- קטלוגים: Google Fonts (Fontsource, קבצים מלאים מהמאגר של Google) ו-Fontshare
- "איזה פונט יש באתר?": זיהוי הפונטים שאתר משתמש בהם, הורדה והתקנה (עם אזהרת רישיון)
- סריקת קישור לכל אתר, ודפדפן מובנה שמתקין כל פונט שמורידים
- המרת WOFF/WOFF2 ל-TTF, ותיקון שמות פנימיים שבורים
- זיהוי פונט מתמונה עם קריאת טקסט אוטומטית (עברית ואנגלית, בלי אינטרנט) ו"דומים לזה"
- חיפוש לפי תו, תיקיית מעקב להתקנה אוטומטית, ריצה ברקע ליד השעון
- סריקת קבצי ASS, Word, Photoshop, Premiere ו-IDML, ואריזה ל-ZIP
- מועדפים, הערות, דירוג, אחרונים, ספריות
- גיבוי ל-Google Drive

## ספרייה משותפת
Fontix כותב את הקובץ `%APPDATA%\Fontix\shared\library.json` בכל שינוי:

```json
{ "app": "Fontix", "version": 1, "updated": "...",
  "fonts": [ { "id", "family", "subfamily", "fullName", "postscript", "hebrewName",
               "file", "index", "weight", "italic", "category", "hasHebrew",
               "hebrew": { "letters", "finals", "niqqud", "geresh", "maqaf" },
               "languages", "libraries", "favorite", "rating" } ] }
```

Retitle, ComicLens ו-SubKit יכולים לקרוא אותו כדי להציג את אותן ספריות ומועדפים.

## בנייה
כל דחיפה ל-main בונה מתקין ב-GitHub Actions (Artifacts). תג `v*` מפרסם גרסה ל-`Elior-sasi/fontix-releases` לעדכון אוטומטי (צריך סוד `RELEASES_TOKEN`).
