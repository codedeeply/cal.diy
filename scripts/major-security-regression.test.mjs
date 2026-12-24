import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { test } from "node:test";

const root = createRequire(resolve("package.json"));
const web = createRequire(resolve("apps/web/package.json"));
function via(parent, dependency) {
  try {
    return createRequire(parent.resolve(`${dependency}/package.json`));
  } catch (error) {
    if (error.code !== "ERR_PACKAGE_PATH_NOT_EXPORTED") throw error;
    return createRequire(parent.resolve(dependency));
  }
}

test("SAML Jackson and TypeORM load with MongoDB 7; BSON and client construction work without a server", () => {
  const jackson = via(web, "@boxyhq/saml-jackson");
  assert.equal(jackson("mongodb/package.json").version, "7.8.0");
  assert.equal(root("./package.json").resolutions.mongodb, "7.8.0");
  const { BSON, MongoClient } = jackson("mongodb");
  const value = { name: "synthetic", count: 2 };
  assert.deepEqual(BSON.deserialize(BSON.serialize(value)), value);
  const client = new MongoClient("mongodb://127.0.0.1:27017", { serverSelectionTimeoutMS: 100 });
  assert.equal(client.options.serverSelectionTimeoutMS, 100);
  assert.ok(web("@boxyhq/saml-jackson"));
  assert.ok(jackson("typeorm").DataSource);
});
