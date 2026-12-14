import { USER_AGENT, VERSION } from "../src/util.ts";

Deno.test("the User-Agent has the form GGG asks for, with a contact", () => {
  const want = /^OAuth [\w.-]+\/[\w.-]+ \(contact: \S+\)/;
  if (!want.test(USER_AGENT)) throw new Error(`User-Agent "${USER_AGENT}" doesn't match ${want}`);
  if (!USER_AGENT.includes(`/${VERSION} `)) {
    throw new Error(`User-Agent "${USER_AGENT}" lacks the version ${VERSION}`);
  }
});
