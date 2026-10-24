/**
 * Weitergeleitete E-Mails, wie gängige Programme sie schreiben (gekürzt, sonst unverändert im Aufbau) – für die
 * Erkennung in `modules/mail/forwarded.ts` und die Integrationstests des E-Mail-Eingangs.
 */

/** Outlook (Desktop, Windows) auf Deutsch: Kopfblock in einem Div mit Linie oben, ohne Trennzeile. */
export const OUTLOOK_DESKTOP_DE = `<html xmlns:o="urn:schemas-microsoft-com:office:office"><head><meta http-equiv="Content-Type" content="text/html; charset=utf-8"><style><!-- p.MsoNormal {margin:0cm;} --></style></head>
<body lang="DE" link="#0563C1"><div class="WordSection1">
<p class="MsoNormal">Hallo zusammen,<o:p></o:p></p><p class="MsoNormal">bitte als Ticket aufnehmen – der Kunde hat mich direkt angeschrieben.<o:p></o:p></p>
<p class="MsoNormal">Gruß<br>Sven<o:p></o:p></p><p class="MsoNormal"><o:p>&nbsp;</o:p></p>
<div><div style="border:none;border-top:solid #E1E1E1 1.0pt;padding:3.0pt 0cm 0cm 0cm">
<p class="MsoNormal"><b>Von:</b> Max Muster &lt;max.muster@kunde.example&gt; <br><b>Gesendet:</b> Montag, 20. Oktober 2026 10:15<br><b>An:</b> Sven Jackels &lt;sven@xperteer.example&gt;<br><b>Cc:</b> Einkauf &lt;einkauf@kunde.example&gt;<br><b>Betreff:</b> Lieferschein druckt nicht<o:p></o:p></p>
</div></div>
<p class="MsoNormal"><o:p>&nbsp;</o:p></p><p class="MsoNormal">Guten Tag Herr Jackels,<o:p></o:p></p><p class="MsoNormal">seit dem Update druckt der Lieferschein nicht mehr.<o:p></o:p></p>
<p class="MsoNormal"><img width="20" height="20" src="cid:image001.png@01DB0000.00000000" alt="Logo"><o:p></o:p></p>
</div></body></html>`;

/** Outlook (Desktop) auf Englisch. */
export const OUTLOOK_DESKTOP_EN = `<div class="WordSection1"><p class="MsoNormal">FYI – please open a ticket.</p><p class="MsoNormal">&nbsp;</p>
<div style="border:none;border-top:solid #E1E1E1 1.0pt;padding:3.0pt 0in 0in 0in"><p class="MsoNormal"><b>From:</b> Jane Doe &lt;jane.doe@customer.example&gt; <br><b>Sent:</b> Monday, October 20, 2026 10:15 AM<br><b>To:</b> Sven Jackels &lt;sven@xperteer.example&gt;<br><b>Subject:</b> Printer offline</p></div>
<p class="MsoNormal">&nbsp;</p><p class="MsoNormal">Hello,</p><p class="MsoNormal">our printer is offline since this morning.</p></div>`;

/** Outlook im Web bzw. neues Outlook: Linie (`hr`), dann Div `divRplyFwdMsg`. */
export const OUTLOOK_WEB_DE = `<div class="elementToProof" style="font-family:Aptos"><span>Bitte übernehmen, danke!</span></div>
<div id="appendonsend"></div><hr style="display:inline-block;width:98%" tabindex="-1">
<div id="divRplyFwdMsg" dir="ltr"><font face="Calibri, sans-serif" style="font-size:11pt" color="#000000"><b>Von:</b> Muster, Max &lt;max.muster@kunde.example&gt;<br><b>Gesendet:</b> Dienstag, 21. Oktober 2026 08:02<br><b>An:</b> Sven Jackels &lt;sven@xperteer.example&gt;<br><b>Betreff:</b> AW: Schnittstelle bricht ab</font><div>&nbsp;</div></div>
<div class="elementToProof"><p>Hallo,</p><p>die Schnittstelle bricht mit Fehler 500 ab.</p></div>`;

/** Outlook im Web auf Englisch. */
export const OUTLOOK_WEB_EN = `<div>See below.</div><hr tabindex="-1" style="display:inline-block; width:98%"><div id="divRplyFwdMsg" dir="ltr"><font face="Calibri, sans-serif" color="#000000" style="font-size:11pt"><b>From:</b> Jane Doe &lt;jane.doe@customer.example&gt;<br><b>Sent:</b> Tuesday, October 21, 2026 8:02 AM<br><b>To:</b> Sven Jackels &lt;sven@xperteer.example&gt;<br><b>Subject:</b> Login fails</font><div>&nbsp;</div></div><div><p>Hi, login fails.</p></div>`;

/** Outlook als reiner Text mit Trennzeile und „[mailto:…]“. */
export const OUTLOOK_TEXT_DE =
  "Bitte anlegen.\r\n\r\nViele Grüße\r\nSven\r\n\r\n-----Ursprüngliche Nachricht-----\r\nVon: Max Muster [mailto:max.muster@kunde.example] \r\nGesendet: Montag, 20. Oktober 2026 10:15\r\nAn: Sven Jackels <sven@xperteer.example>\r\nBetreff: Lieferschein druckt nicht\r\n\r\nGuten Tag,\r\n\r\nder Lieferschein druckt nicht.\r\n\r\nGruß Max\r\n";

/** Gmail (englische Oberfläche). */
export const GMAIL_EN = `<div dir="ltr">Can you take this one?<br><br><div class="gmail_quote"><div dir="ltr" class="gmail_attr">---------- Forwarded message ---------<br>From: <strong class="gmail_sendername" dir="auto">Jane Doe</strong> <span dir="auto">&lt;<a href="mailto:jane.doe@customer.example">jane.doe@customer.example</a>&gt;</span><br>Date: Mon, 20 Oct 2026 at 10:15<br>Subject: Printer offline<br>To: Sven &lt;<a href="mailto:sven@xperteer.example">sven@xperteer.example</a>&gt;<br></div><br><br><div dir="ltr">Hello,<div>the printer is offline.</div></div></div></div>`;

/** Gmail (deutsche Oberfläche: Trennzeile und „Von:“ deutsch, übrige Felder englisch). */
export const GMAIL_DE = `<div dir="ltr"><br><br><div class="gmail_quote"><div dir="ltr" class="gmail_attr">---------- Weitergeleitete Nachricht ---------<br>Von: <strong class="gmail_sendername" dir="auto">Max Muster</strong> <span dir="auto">&lt;<a href="mailto:max.muster@kunde.example">max.muster@kunde.example</a>&gt;</span><br>Date: Mo., 20. Okt. 2026 um 10:15 Uhr<br>Subject: Lieferschein druckt nicht<br>To: &lt;<a href="mailto:sven@xperteer.example">sven@xperteer.example</a>&gt;<br></div><br><br><div dir="ltr">Guten Tag,<div>der Lieferschein druckt nicht.</div></div></div></div>`;

/** Apple Mail (deutsch): Trennzeile, Kopfblock als Divs in einem Zitat. */
export const APPLE_MAIL_DE = `<html><body style="overflow-wrap: break-word;"><div>Zur Info.</div><div><br><blockquote type="cite"><div>Anfang der weitergeleiteten Nachricht:</div><br class="Apple-interchange-newline"><div style="margin: 0px;"><span style="font-family: -webkit-system-font;"><b>Von: </b></span><span style="font-family: -webkit-system-font;">Max Muster &lt;max.muster@kunde.example&gt;</span></div><div style="margin: 0px;"><span><b>Betreff: </b></span><span><b>Lieferschein druckt nicht</b></span></div><div style="margin: 0px;"><span><b>Datum: </b></span><span>20. Oktober 2026 um 10:15:00 MESZ</span></div><div style="margin: 0px;"><span><b>An: </b></span><span>Sven Jackels &lt;sven@xperteer.example&gt;</span></div><br><div><div>Guten Tag,</div><div>der Lieferschein druckt nicht.</div></div></blockquote></div></body></html>`;

/** Apple Mail (englisch). */
export const APPLE_MAIL_EN = `<div>FYI</div><div><br><blockquote type="cite"><div>Begin forwarded message:</div><br class="Apple-interchange-newline"><div><span><b>From: </b></span><span>"Doe, Jane" &lt;jane.doe@customer.example&gt;</span></div><div><span><b>Subject: </b></span><span><b>Printer offline</b></span></div><div><span><b>Date: </b></span><span>20 October 2026 at 10:15:00 CEST</span></div><div><span><b>To: </b></span><span>sven@xperteer.example</span></div><br><div>Hello, the printer is offline.</div></blockquote></div>`;

/** Weiterleitung einer Weiterleitung: Maßgeblich ist der äußere Kopfblock (Erika), nicht der innere (Max). */
export const NESTED_FORWARD = `<p>Bitte anlegen.</p><div style="border-top:solid #E1E1E1 1.0pt"><p><b>Von:</b> Erika Beispiel &lt;erika@kunde.example&gt;<br><b>Gesendet:</b> Dienstag, 21. Oktober 2026 09:00<br><b>An:</b> Sven Jackels &lt;sven@xperteer.example&gt;<br><b>Betreff:</b> WG: Lieferschein druckt nicht</p></div><p>Hallo Sven, siehe unten – auch bei uns.</p><div style="border-top:solid #E1E1E1 1.0pt"><p><b>Von:</b> Max Muster &lt;max.muster@kunde.example&gt;<br><b>Gesendet:</b> Montag, 20. Oktober 2026 10:15<br><b>An:</b> Erika Beispiel &lt;erika@kunde.example&gt;<br><b>Betreff:</b> Lieferschein druckt nicht</p></div><p>Der Lieferschein druckt nicht.</p>`;
