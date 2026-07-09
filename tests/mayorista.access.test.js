// Test de integración contra el backend real (requiere `npm run dev` corriendo
// en TEST_BASE_URL con la base de datos conectada). Usa la cuenta de prueba
// "minorista" (rol cliente) ya sembrada en la BD — ver HuevosVault/Estado Actual.md.
import { test, before } from "node:test";
import assert from "node:assert/strict";

const BASE_URL = process.env.TEST_BASE_URL || "http://localhost:3000";

let clienteToken;
let adminToken;

async function login(email, password) {
  const res = await fetch(`${BASE_URL}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
    signal: AbortSignal.timeout(5000),
  }).catch((err) => {
    throw new Error(
      `No se pudo contactar ${BASE_URL}. ¿Está corriendo el backend (npm run dev)? Causa: ${err.message}`
    );
  });
  assert.equal(res.status, 200, `Login de ${email} falló — revisa que la cuenta siga sembrada en la BD`);
  const body = await res.json();
  const token = body.data?.token;
  assert.ok(token, `El login de ${email} no devolvió un token utilizable`);
  return token;
}

before(async () => {
  clienteToken = await login("tutorkevin159@gmail.com", "Minorista1");
  adminToken = await login("kevinanthonytenoriorojas159@gmail.com", "password");
});

test("POST /mayorista/pedidos rechaza a un usuario con rol cliente (no admin)", async () => {
  const res = await fetch(`${BASE_URL}/mayorista/pedidos`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${clienteToken}`,
    },
    body: JSON.stringify({
      cliente_id: 1,
      items: [{ producto_id: 1, cantidad: 1, precio_unitario: 1, nombre_producto: "x" }],
    }),
    signal: AbortSignal.timeout(5000),
  });

  assert.equal(
    res.status,
    403,
    `Se esperaba 403 (acceso restringido a admin), se obtuvo ${res.status}. ` +
      `Un usuario con rol "cliente" no debería poder crear pedidos mayoristas (SDI-168).`
  );
});

test("POST /mayorista/pedidos sigue funcionando para un usuario admin (sin regresión)", async () => {
  const res = await fetch(`${BASE_URL}/mayorista/pedidos`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${adminToken}`,
    },
    body: JSON.stringify({
      cliente_id: 1,
      items: [{ producto_id: 1, cantidad: 1, precio_unitario: 1, nombre_producto: "x" }],
    }),
    signal: AbortSignal.timeout(5000),
  });

  assert.equal(
    res.status,
    201,
    `Se esperaba 201 (creado), se obtuvo ${res.status}. El fix de SDI-168 no debe bloquear a admin.`
  );
});
