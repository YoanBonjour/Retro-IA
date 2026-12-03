/* ---------- Create printer server ---------- */
import http from "node:http";
import { readFile } from "node:fs/promises";
import { formatTicket } from "./src/js/ticket.js";
import { Printer } from "@node-escpos/core";
import USB from "@node-escpos/usb-adapter";
const ESC = 0x1b;
const GS = 0x1d;

const bold = (on) => Buffer.from([ESC, 0x45, on ? 1 : 0]);
const size = (width, height) =>
  Buffer.from([GS, 0x21, (width - 1) * 16 + (height - 1)]);
const invert = (on) => Buffer.from([GS, 0x42, on ? 1 : 0]);

const VENDOR_ID = 0x4b43;
const PRODUCT_ID = 0x3830;

function printOnPaper(text) {
  return new Promise((resolve, reject) => {
    let device;
    try {
      device = new USB(VENDOR_ID, PRODUCT_ID);
    } catch {
      reject(new Error("Imprimante introuvable"));
      return;
    }

    device.open((error) => {
      if (error) {
        reject(new Error("Impossible d'ouvrir l'imprimante"));
        return;
      }

      try {
        const printer = new Printer(device, { encoding: "GB18030", width: 32 });
        printer.align("ct");
        for (const line of text.split("\n")) {
          if (line.startsWith("EIKON")) {
            printer.raw(bold(true));
            printer.raw(size(1, 1));
            printer.text(line);
            printer.raw(size(1, 1));
            printer.raw(bold(false));
          } else if (line.startsWith("SYSTEM-84")) {
            printer.raw(bold(true));
            printer.raw(size(3, 1));
            printer.text(line);
            printer.raw(size(1, 1));
            printer.raw(bold(false));
          } else if (line.startsWith("TICKET")) {
            printer.raw(bold(true));
            printer.raw(size(2, 1));
            printer.text(line);
            printer.raw(size(1, 1));
            printer.raw(bold(false));
          } else if (line.startsWith("67") || line.startsWith("QUOICOUBEH")) {
            printer.cut();
            printer.raw(bold(true));
            printer.raw(size(3, 3));
            printer.text(line);
            printer.raw(size(1, 1));
            printer.raw(bold(false));
            printer.cut();
          } else {
            printer.text(line);
          }
        }
        printer.text("");
        printer.raw(Buffer.from([ESC, 0x61, 1])); // centre
        printer.raw(qrCommand("https://www.instagram.com/yoan.io/"));
        printer.raw(Buffer.from([ESC, 0x61, 0])); // retour a gauche
        printer.raw(Buffer.from([ESC, 0x64, 3])); // avance de 3 lignes
        printer.cut();
        let finished = false;
        const done = () => {
          if (finished) return;
          finished = true;
          resolve();
        };
        printer.close(done);
        setTimeout(done, 2000);
      } catch (printError) {
        reject(printError);
      }
    });
  });
}

function qrCommand(text, moduleSize = 6) {
  const data = Buffer.from(text, "utf8");
  const storeLength = data.length + 3;

  return Buffer.concat([
    Buffer.from([GS, 0x28, 0x6b, 0x04, 0x00, 0x31, 0x41, 0x32, 0x00]), // modele
    Buffer.from([GS, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x43, moduleSize]), // taille d'un carre
    Buffer.from([GS, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x45, 49]), // correction d'erreur (niveau M)
    Buffer.from([
      GS,
      0x28,
      0x6b,
      storeLength % 256,
      Math.floor(storeLength / 256),
      0x31,
      0x50,
      0x30,
    ]), // annonce des donnees
    data, // les donnees
    Buffer.from([GS, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x51, 0x30]), // impression
  ]);
}

let queue = Promise.resolve();

function enqueue(text) {
  const job = queue.then(() => printOnPaper(text));
  queue = job.catch(() => {});
  return job;
}

const PORT = 4000;
const clients = new Set();
const history = [];

function broadcast(ticket) {
  const message = `data: ${JSON.stringify(ticket)}\n\n`;
  for (const client of clients) {
    client.write(message);
  }
}

async function printTicket({ number, answer }) {
  const text = formatTicket(answer, number);

  console.log("\n" + text + "\n");

  await enqueue(text);

  const ticket = { number, text };
  history.push(ticket);
  if (history.length > 50) history.shift();

  broadcast(ticket);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);

  if (req.method === "GET" && url.pathname === "/") {
    try {
      const html = await readFile(
        new URL("./printer.html", import.meta.url),
        "utf-8",
      );
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.end(html);
    } catch {
      res.statusCode = 500;
      res.end("printer.html introuvable");
    }
    return;
  }

  if (req.method === "GET" && url.pathname === "/stream") {
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    });
    res.write(": connecte\n\n");
    for (const ticket of history) {
      res.write(`data: ${JSON.stringify(ticket)}\n\n`);
    }
    clients.add(res);
    req.on("close", () => clients.delete(res));
    return;
  }

  if (req.method === "GET" && url.pathname === "/status") {
    res.end("ok");
    return;
  }

  if (req.method === "POST" && url.pathname === "/print") {
    let body = "";

    req.on("data", (chunk) => {
      body += chunk;
    });

    req.on("end", async () => {
      let ticket;
      try {
        ticket = JSON.parse(body);
      } catch {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: "Ticket invalide" }));
        return;
      }

      try {
        await printTicket(ticket);
        res.end(JSON.stringify({ printed: true }));
      } catch (error) {
        console.error("Erreur impression :", error);
        res.statusCode = 500;
        res.end(JSON.stringify({ error: error.message }));
      }
    });
    return;
  }

  res.statusCode = 404;
  res.end("Not found");
});

server.listen(PORT, () => {
  console.log(`Serveur imprimante pret : http://localhost:${PORT}`);
});
