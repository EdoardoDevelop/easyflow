import { describe, expect, it } from "vitest";
import { cleanHtml, htmlToText, isEmptyHtml, textToHtml } from "./richtext";
import { fillPlaceholders, signatureHtml, withSignature } from "./signature";

const PNG = "data:image/png;base64,iVBORw0KGgo=";

describe("cleanHtml", () => {
  it("tiene la formattazione e toglie script, eventi, classi e stili di Outlook", () => {
    const { html } = cleanHtml(
      `<html><head><style>p{}</style></head><body><!--[if gte mso 9]>x<![endif]-->` +
        `<p class="MsoNormal" style="mso-line-height-rule:exactly;color:#c00;font-size:11pt" onclick="x()"><b>Mario</b> <i>Rossi</i><o:p></o:p></p>` +
        `<script>alert(1)</script><a href="javascript:alert(1)">no</a><a href="https://easytech.it">sito</a></body></html>`,
    );
    expect(html).toContain('<p style="color:#c00; font-size:11pt"><b>Mario</b> <i>Rossi</i></p>');
    expect(html).not.toMatch(/script|onclick|MsoNormal|mso-|o:p|javascript/);
    expect(html).toContain('<a href="https://easytech.it" target="_blank">sito</a>');
    expect(html).toContain("<a>no</a>");
  });

  it("mette le immagini incollate al posto dei file del PC di Outlook, in ordine", () => {
    const r = cleanHtml(`<p><img src="file:///C:/Users/x/clip_image001.png" width="120"> <img src="cid:abc"></p>`, [PNG]);
    expect(r.html).toBe(`<p><img src="${PNG}" width="120"> </p>`);
    expect(r.lost).toBe(1);
  });

  it("tiene immagini incorporate e da internet", () => {
    expect(cleanHtml(`<img src="${PNG}"><img src="https://x.it/logo.png">`).html).toBe(
      `<img src="${PNG}"><img src="https://x.it/logo.png">`,
    );
  });
});

describe("testo e html", () => {
  it("htmlToText: paragrafi, a capo ed elenchi", () => {
    expect(htmlToText("<p>Buongiorno,</p><p>riga<br>due</p><ul><li>uno</li><li>due</li></ul>")).toBe(
      "Buongiorno,\n\nriga\ndue\n\n• uno\n• due",
    );
  });
  it("textToHtml protegge i caratteri speciali", () => {
    expect(textToHtml("a < b & c\nd")).toBe("a &lt; b &amp; c<br>d");
  });
  it("isEmptyHtml: vuoto senza testo né immagini", () => {
    expect(isEmptyHtml("<p><br></p>")).toBe(true);
    expect(isEmptyHtml(`<p><img src="${PNG}"></p>`)).toBe(false);
    expect(isEmptyHtml("<p>ok</p>")).toBe(false);
  });
});

describe("firma", () => {
  const t = {
    number: "31042",
    title: "Stampante",
    group: "Assistenza",
    customer: { id: 1, name: "Anna Bianchi", email: "a@b.it", phone: "" },
  };
  it("riempie i segnaposto di Zammad e toglie quelli sconosciuti", () => {
    expect(
      fillPlaceholders(
        "#{user.firstname} #{user.lastname} · #{ticket.group.name} #{ticket.number} #{config.fqdn}",
        { firstname: "Edo", lastname: "R<s>" },
        t,
      ),
    ).toBe("Edo R&lt;s&gt; · Assistenza 31042 ");
  });
  it("sceglie la firma giusta", () => {
    const group = { html: "<p>#{user.firstname}</p>", user: { firstname: "Edo" } };
    expect(signatureHtml("group", "<p>mia</p>", group, t)).toBe("<p>Edo</p>");
    expect(signatureHtml("mine", "<p>mia</p>", group, t)).toBe("<p>mia</p>");
    expect(signatureHtml("none", "<p>mia</p>", group, t)).toBe("");
    expect(signatureHtml("group", "", { html: null, user: {} }, t)).toBe("");
    // firma del gruppo in testo semplice
    expect(signatureHtml("group", "", { html: "Edo\nAssistenza", user: {} }, t)).toBe("Edo<br>Assistenza");
  });
  it("va in fondo al messaggio", () => {
    expect(withSignature("<p>ciao</p>", "<p>Edo</p>")).toBe('<p>ciao</p><br><br><div data-signature="true"><p>Edo</p></div>');
    expect(withSignature("<p>ciao</p>", "")).toBe("<p>ciao</p>");
  });
});
