// Test de integración contra el backend real + la API real (modo test) de Culqi.
// Requiere `npm run dev` corriendo con CULQI_SECRET_KEY/VITE_CULQI_PUBLIC_KEY
// configuradas en modo test (sk_test_/pk_test_) — SDI-170. No usa mocks: crea
// un pedido real, tokeniza una tarjeta de prueba de Culqi y cobra de verdad
// contra el sandbox de Culqi.
import "dotenv/config";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "fs";
import { join } from "path";
import pool from "../config/database.js";

const BASE_URL = process.env.TEST_BASE_URL || "http://localhost:3000";
const CULQI_PUBLIC_KEY = readFrontendPublicKey();

function readFrontendPublicKey() {
  // El backend no carga el .env del frontend; lo leemos directo para el test.
  const envPath = join(process.cwd(), "..", "Front-Empresa-Huevos", ".env");
  const content = readFileSync(envPath, "utf8");
  const match = content.match(/^VITE_CULQI_PUBLIC_KEY=(.+)$/m);
  if (!match) throw new Error("No se encontró VITE_CULQI_PUBLIC_KEY en Front-Empresa-Huevos/.env");
  return match[1].trim();
}

let clienteToken;
let clienteEmail = "tutorkevin159@gmail.com";

before(async () => {
  const res = await fetch(`${BASE_URL}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: clienteEmail, password: "Minorista1" }),
    signal: AbortSignal.timeout(5000),
  }).catch((err) => {
    throw new Error(`No se pudo contactar ${BASE_URL}. ¿Está corriendo el backend? Causa: ${err.message}`);
  });
  assert.equal(res.status, 200, "Login de la cuenta minorista de prueba falló");
  const body = await res.json();
  clienteToken = body.data?.token;
  assert.ok(clienteToken, "El login no devolvió un token utilizable");
});

after(async () => {
  await pool.end();
});

async function crearPedidoDePrueba(metodoPago = "tarjeta") {
  const [[producto]] = await pool.query(
    "SELECT id, precio FROM productos WHERE estado = 'activo' AND stock > 0 LIMIT 1"
  );
  const res = await fetch(`${BASE_URL}/pedidos`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${clienteToken}` },
    body: JSON.stringify({
      items: [{ producto_id: producto.id, cantidad: 1 }],
      metodo_pago: metodoPago,
      dir_calle: "Av. de Prueba 123",
      dir_distrito: "San Isidro",
    }),
    signal: AbortSignal.timeout(5000),
  });
  const body = await res.json();
  assert.equal(res.status, 201, `No se pudo crear el pedido de prueba: ${JSON.stringify(body)}`);
  return body.data;
}

async function tokenizarTarjetaDePrueba(cardNumber) {
  const res = await fetch("https://secure.culqi.com/v2/tokens", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${CULQI_PUBLIC_KEY}` },
    body: JSON.stringify({
      card_number: cardNumber,
      cvv: "123",
      expiration_month: "09",
      expiration_year: "2030",
      email: clienteEmail,
    }),
    signal: AbortSignal.timeout(10000),
  });
  const body = await res.json();
  return { status: res.status, body };
}

test("POST /pagos/culqi/cargo cobra de verdad (sandbox) con una tarjeta de prueba válida y marca el pedido pagado", {
  skip: "Cuenta Culqi en panel de prueba pendiente de validación de comercio (~24h, mensaje del propio panel al 2026-07-09). " +
    "Confirmado por diagnóstico manual: la tokenización y GET /v2/charges funcionan con las llaves reales; " +
    "POST /v2/charges devuelve api_error genérico independientemente del payload — no es un bug de nuestro código. " +
    "Quitar este skip y volver a correr una vez que Culqi confirme la validación por correo.",
}, async () => {
  const pedido = await crearPedidoDePrueba();

  const { status: tokenStatus, body: tokenBody } = await tokenizarTarjetaDePrueba("4111111111111111");
  assert.equal(tokenStatus, 201, `Culqi no devolvió un token: ${JSON.stringify(tokenBody)}`);

  const res = await fetch(`${BASE_URL}/pagos/culqi/cargo`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${clienteToken}` },
    body: JSON.stringify({ pedido_id: pedido.id, culqi_token: tokenBody.id }),
    signal: AbortSignal.timeout(10000),
  });
  const body = await res.json();

  assert.equal(res.status, 200, `Se esperaba 200, se obtuvo ${res.status}: ${JSON.stringify(body)}`);
  assert.ok(body.charge_id, "La respuesta debe incluir el charge_id de Culqi");

  const [[pedidoActualizado]] = await pool.query(
    "SELECT estado, estado_pago FROM pedidos WHERE id = ?",
    [pedido.id]
  );
  assert.equal(pedidoActualizado.estado_pago, "pagado");
  assert.equal(pedidoActualizado.estado, "confirmado");
});

test("POST /pagos/culqi/cargo rechaza un token inválido sin marcar el pedido como pagado", async () => {
  const pedido = await crearPedidoDePrueba();

  const res = await fetch(`${BASE_URL}/pagos/culqi/cargo`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${clienteToken}` },
    body: JSON.stringify({ pedido_id: pedido.id, culqi_token: "tkn_test_token_invalido_00000000" }),
    signal: AbortSignal.timeout(10000),
  });

  assert.equal(res.status, 402, `Se esperaba 402 (pago rechazado), se obtuvo ${res.status}`);

  const [[pedidoActualizado]] = await pool.query(
    "SELECT estado_pago FROM pedidos WHERE id = ?",
    [pedido.id]
  );
  assert.equal(pedidoActualizado.estado_pago, "pendiente");
});
