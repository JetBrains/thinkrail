import { describe, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCsr, OIDS } from "./csr";
import { integer, oid, sequence, setOf, tlv } from "./der";
import { decodeOid, parseCsr, readDer } from "./testAcme";

const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString("hex");
const keys = () => generateKeyPairSync("ec", { namedCurve: "P-256" });

describe("DER encoder", () => {
	test("encodes short and long lengths minimally", () => {
		expect(hex(tlv(0x04, new Uint8Array(3)))).toBe("0403000000");
		expect(hex(tlv(0x04, new Uint8Array(200)).subarray(0, 3))).toBe("0481c8");
		expect(hex(tlv(0x04, new Uint8Array(300)).subarray(0, 4))).toBe("0482012c");
		expect(readDer(tlv(0x04, new Uint8Array(300))).content).toHaveLength(300);
	});

	test("encodes OIDs and non-negative INTEGERs", () => {
		expect(hex(oid("1.2.840.113549"))).toBe("06062a864886f70d");
		expect(decodeOid(readDer(oid(OIDS.extensionRequest)).content)).toBe(OIDS.extensionRequest);
		expect(hex(integer(0))).toBe("020100");
		expect(hex(integer(128))).toBe("02020080");
		expect(hex(integer(Uint8Array.of(0, 0, 0x7f)))).toBe("02017f");
	});

	test("sorts SET OF members by encoding", () => {
		expect(hex(setOf(integer(2), integer(1)))).toBe("3106020101020102");
	});

	test("the reader refuses non-minimal lengths and trailing bytes", () => {
		expect(() => readDer(Uint8Array.of(0x04, 0x81, 0x01, 0x00))).toThrow("non-minimal");
		expect(() => readDer(Uint8Array.of(0x05, 0x00, 0x00))).toThrow("trailing");
		expect(() => readDer(Uint8Array.of(0x30, 0x03, 0x02, 0x01))).toThrow("overruns");
		expect(readDer(sequence(integer(1), integer(2))).children).toHaveLength(2);
	});
});

describe("createCsr", () => {
	test("round-trips subject, key, subjectAltName and a valid signature", () => {
		const pair = keys();
		const csr = parseCsr(
			createCsr(
				[
					{ type: "ip", value: "203.0.113.7" },
					{ type: "ip", value: "2001:db8::1" },
					{ type: "dns", value: "host.example.org" },
				],
				pair,
			),
		);
		expect(csr).toEqual({
			version: 0,
			commonName: "host.example.org",
			spki: new Uint8Array(pair.publicKey.export({ type: "spki", format: "der" })),
			identifiers: [
				{ type: "ip", value: "203.0.113.7" },
				{ type: "ip", value: "2001:db8::1" },
				{ type: "dns", value: "host.example.org" },
			],
			extensionRequestOid: OIDS.extensionRequest,
			signatureAlgorithm: OIDS.ecdsaWithSha256,
			signatureValid: true,
		});
	});

	test("encodes IP addresses as 4 or 16 bytes and leaves an IP-only subject empty", () => {
		const der = createCsr(
			[
				{ type: "ip", value: "198.51.100.1" },
				{ type: "ip", value: "2001:db8::ff00:42:8329" },
			],
			keys(),
		);
		const info = readDer(der).children[0];
		expect(hex(info?.children[1]?.raw ?? new Uint8Array())).toBe("3000");
		expect(hex(der)).toContain(`8704${hex(Uint8Array.of(198, 51, 100, 1))}`);
		expect(hex(der)).toContain("871020010db8000000000000ff0000428329");
	});

	test.skipIf(!Bun.which("openssl"))("openssl verifies the request signature", () => {
		const dir = mkdtempSync(join(tmpdir(), "trpi-tls-csr-"));
		try {
			const path = join(dir, "request.der");
			writeFileSync(
				path,
				createCsr(
					[
						{ type: "ip", value: "203.0.113.9" },
						{ type: "dns", value: "a.example" },
					],
					keys(),
				),
			);
			const result = Bun.spawnSync([
				"openssl",
				"req",
				"-inform",
				"DER",
				"-in",
				path,
				"-noout",
				"-verify",
				"-text",
			]);
			const output = `${result.stdout.toString()}${result.stderr.toString()}`;
			expect(result.exitCode).toBe(0);
			expect(output).toMatch(/verify OK/i);
			expect(output).toContain("IP Address:203.0.113.9");
			expect(output).toContain("DNS:a.example");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
