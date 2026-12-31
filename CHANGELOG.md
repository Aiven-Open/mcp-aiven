# Changelog

## [1.26.1](https://github.com/Aiven-Open/mcp-aiven/compare/v1.26.0...v1.26.1) (2026-12-31)


### Bug Fixes

* remove the broken application metrics tool [EVERSQL-2153] ([#235](https://github.com/Aiven-Open/mcp-aiven/issues/235)) ([f7e04a5](https://github.com/Aiven-Open/mcp-aiven/commit/f7e04a5fd6587a86cc2bc55d9766246fde140891))

## [1.26.0](https://github.com/Aiven-Open/mcp-aiven/compare/v1.25.0...v1.26.0) (2026-12-31)


### Features

* suggest creating agents for relevant actions ([#233](https://github.com/Aiven-Open/mcp-aiven/issues/233)) ([2a0b68f](https://github.com/Aiven-Open/mcp-aiven/commit/2a0b68f2ca983bb692158aac9ca40eff79204c0c))

## [1.25.0](https://github.com/Aiven-Open/mcp-aiven/compare/v1.24.1...v1.25.0) (2026-12-28)


### Features

* add managed agents tools ([#227](https://github.com/Aiven-Open/mcp-aiven/issues/227)) ([f773d7d](https://github.com/Aiven-Open/mcp-aiven/commit/f773d7d2df203ef69fd5579e6ad5d2c5b25f1bd8))

## [1.24.1](https://github.com/Aiven-Open/mcp-aiven/compare/v1.24.0...v1.24.1) (2026-12-28)


### Bug Fixes

* **transport:** Accept percent-encoded '=' in MCP query string [EVERSQL-2102] ([#228](https://github.com/Aiven-Open/mcp-aiven/issues/228)) ([bef72d2](https://github.com/Aiven-Open/mcp-aiven/commit/bef72d239c99c48cb8d974da6f69f53720ea0cba))

## [1.24.0](https://github.com/Aiven-Open/mcp-aiven/compare/v1.23.1...v1.24.0) (2026-12-22)


### Features

* implement elicitation for the send feedback tool ([#220](https://github.com/Aiven-Open/mcp-aiven/issues/220)) ([da96fe3](https://github.com/Aiven-Open/mcp-aiven/commit/da96fe3b6d97436a54054fd8224528e4f859a7cd))

## [1.23.1](https://github.com/Aiven-Open/mcp-aiven/compare/v1.23.0...v1.23.1) (2026-12-22)


### Bug Fixes

* tighten service data handling in tool responses ([#222](https://github.com/Aiven-Open/mcp-aiven/issues/222)) ([641535a](https://github.com/Aiven-Open/mcp-aiven/commit/641535acfd251fb589f4931b4d81e2c44462d240))

## [1.23.0](https://github.com/Aiven-Open/mcp-aiven/compare/v1.22.1...v1.23.0) (2026-12-21)


### Features

* Support creating applications from public container images ([#212](https://github.com/Aiven-Open/mcp-aiven/issues/212)) ([d462484](https://github.com/Aiven-Open/mcp-aiven/commit/d46248405758895fe4f89a18fb4de475c8b8a824))


### Bug Fixes

* add privacy policy, security, and add to kiro one click button to readme ([#221](https://github.com/Aiven-Open/mcp-aiven/issues/221)) ([84ff8cc](https://github.com/Aiven-Open/mcp-aiven/commit/84ff8cc09461156cce792fe256b7072fb0f6ce1b))

## [1.22.1](https://github.com/Aiven-Open/mcp-aiven/compare/v1.22.0...v1.22.1) (2026-12-15)


### Bug Fixes

* **applications:** mark aiven_application_create as open world ([#213](https://github.com/Aiven-Open/mcp-aiven/issues/213)) ([a894dbf](https://github.com/Aiven-Open/mcp-aiven/commit/a894dbf0959a52c45eba2d629b69fee673186830))

## [1.22.0](https://github.com/Aiven-Open/mcp-aiven/compare/v1.21.2...v1.22.0) (2026-12-13)


### Features

* add aiven_send_feedback tool ([#210](https://github.com/Aiven-Open/mcp-aiven/issues/210)) ([8e03e67](https://github.com/Aiven-Open/mcp-aiven/commit/8e03e67e0df665e936b9755ee21b64633246994d))

## [1.21.2](https://github.com/Aiven-Open/mcp-aiven/compare/v1.21.1...v1.21.2) (2026-12-13)


### Bug Fixes

* fix aiven_service_list state filter ([#208](https://github.com/Aiven-Open/mcp-aiven/issues/208)) ([6532e8c](https://github.com/Aiven-Open/mcp-aiven/commit/6532e8c0eee67b8836bd627fb977daacd4c37dad))

## [1.21.1](https://github.com/Aiven-Open/mcp-aiven/compare/v1.21.0...v1.21.1) (2026-12-08)


### Bug Fixes

* **applications:** Fix the wrong button label reference ([#201](https://github.com/Aiven-Open/mcp-aiven/issues/201)) ([d07c8ee](https://github.com/Aiven-Open/mcp-aiven/commit/d07c8eed0ad623cbe2c811384c32ef0e17a37253))
* **applications:** Tell agents about request-only regions [APP-634] ([#207](https://github.com/Aiven-Open/mcp-aiven/issues/207)) ([62243dc](https://github.com/Aiven-Open/mcp-aiven/commit/62243dc9e95aee31419459f3eeaa54cc46353ea7))
* **context:** steer agents to the catalog for cross-service search ([#206](https://github.com/Aiven-Open/mcp-aiven/issues/206)) ([3b00499](https://github.com/Aiven-Open/mcp-aiven/commit/3b0049922e25e3b463e5451be5d285cbd9113f25))
* never forward an X-MCP-Client value the Aiven API rejects ([#205](https://github.com/Aiven-Open/mcp-aiven/issues/205)) ([a12f6fc](https://github.com/Aiven-Open/mcp-aiven/commit/a12f6fcc38a5d2d3fa02f328dbd9090f8641dbf0))
* update list of supported tools ([#204](https://github.com/Aiven-Open/mcp-aiven/issues/204)) ([cd17ddc](https://github.com/Aiven-Open/mcp-aiven/commit/cd17ddc41bfe05e028dd7538192be9ecf065e902))

## [1.21.0](https://github.com/Aiven-Open/mcp-aiven/compare/v1.20.0...v1.21.0) (2026-11-19)


### Features

* **applications:** Add new build visibility features [APP-510] ([#198](https://github.com/Aiven-Open/mcp-aiven/issues/198)) ([7436bfa](https://github.com/Aiven-Open/mcp-aiven/commit/7436bfaf7357783c62e518613cdd9ab0d822feab))
* **applications:** Add new release management features [APP-611] ([#199](https://github.com/Aiven-Open/mcp-aiven/issues/199)) ([36c85c5](https://github.com/Aiven-Open/mcp-aiven/commit/36c85c5fd2a36bab376e55b05e77301b5e8a4c0b))

## [1.20.0](https://github.com/Aiven-Open/mcp-aiven/compare/v1.19.0...v1.20.0) (2026-11-11)


### Features

* add Aiven context catalog tools under the context scope ([#189](https://github.com/Aiven-Open/mcp-aiven/issues/189)) ([7e45c19](https://github.com/Aiven-Open/mcp-aiven/commit/7e45c190f0711723883664c72488ab32b3ec471f))

## [1.19.0](https://github.com/Aiven-Open/mcp-aiven/compare/v1.18.1...v1.19.0) (2026-11-05)


### Features

* **applications:** add a tool to verify a custom domain ([#195](https://github.com/Aiven-Open/mcp-aiven/issues/195)) ([9d09262](https://github.com/Aiven-Open/mcp-aiven/commit/9d09262d99e24438a750164286238b1b73512107))


### Bug Fixes

* read API error codes from the errors list ([#193](https://github.com/Aiven-Open/mcp-aiven/issues/193)) ([ac12dda](https://github.com/Aiven-Open/mcp-aiven/commit/ac12dda2a9fbbe03655c984a11a9c555480b9eed))

## [1.18.1](https://github.com/Aiven-Open/mcp-aiven/compare/v1.18.0...v1.18.1) (2026-10-31)


### Bug Fixes

* send required mode to the run-query tool ([#191](https://github.com/Aiven-Open/mcp-aiven/issues/191)) ([971f0e7](https://github.com/Aiven-Open/mcp-aiven/commit/971f0e7c7e5dd55e6bb5aff00d6129ed8bae438f))

## [1.18.0](https://github.com/Aiven-Open/mcp-aiven/compare/v1.17.1...v1.18.0) (2026-10-20)


### Features

* add opensearch to services_scope [EVERSQL-2078] ([#187](https://github.com/Aiven-Open/mcp-aiven/issues/187)) ([c4bfa9c](https://github.com/Aiven-Open/mcp-aiven/commit/c4bfa9c9a405163bdf88e9e84cc69505274096b0))
* Improve plan and pricing discovery [APP-398] ([#174](https://github.com/Aiven-Open/mcp-aiven/issues/174)) ([9c8cf2c](https://github.com/Aiven-Open/mcp-aiven/commit/9c8cf2c0affbbc73e60de767071d7a8ed8b2dfe1))


### Bug Fixes

* Keep trusted guidance outside untrusted response boundaries ([#172](https://github.com/Aiven-Open/mcp-aiven/issues/172)) ([ea99b95](https://github.com/Aiven-Open/mcp-aiven/commit/ea99b95e095c9f5ad11406596a18ed5927da86ef))

## [1.17.1](https://github.com/Aiven-Open/mcp-aiven/compare/v1.17.0...v1.17.1) (2026-10-05)


### Bug Fixes

* put core service fields first in aiven_service_get responses ([#179](https://github.com/Aiven-Open/mcp-aiven/issues/179)) ([f92409a](https://github.com/Aiven-Open/mcp-aiven/commit/f92409a3bdf988660eae6205ce084964eab15f58))

## [1.17.0](https://github.com/Aiven-Open/mcp-aiven/compare/v1.16.0...v1.17.0) (2026-10-04)


### Features

* Add explicit support for application_service_credential integration type [APP-393] ([#171](https://github.com/Aiven-Open/mcp-aiven/issues/171)) ([7e6f2a9](https://github.com/Aiven-Open/mcp-aiven/commit/7e6f2a93f1ed257eaa6b060279e2fbdc9a136f89))
* read engine default version from the API instead of hardcoding it ([#177](https://github.com/Aiven-Open/mcp-aiven/issues/177)) ([6ea8280](https://github.com/Aiven-Open/mcp-aiven/commit/6ea82808f1fcdb71844a0a202a0af0527bdb0af4))

## [1.16.0](https://github.com/Aiven-Open/mcp-aiven/compare/v1.15.3...v1.16.0) (2026-09-22)


### Features

* Add VCS integration initialize tool [APP-388] ([#169](https://github.com/Aiven-Open/mcp-aiven/issues/169)) ([087c9d3](https://github.com/Aiven-Open/mcp-aiven/commit/087c9d3296a305004abeec283b78a06e0b18e11b))

## [1.15.3](https://github.com/Aiven-Open/mcp-aiven/compare/v1.15.2...v1.15.3) (2026-08-27)


### Bug Fixes

* trigger application redeploy via the redeploy endpoint ([#166](https://github.com/Aiven-Open/mcp-aiven/issues/166)) ([76a4666](https://github.com/Aiven-Open/mcp-aiven/commit/76a4666976ad7eb5a28e3aa1ea49f09041e03580))

## [1.15.2](https://github.com/Aiven-Open/mcp-aiven/compare/v1.15.1...v1.15.2) (2026-08-09)


### Bug Fixes

* log environment variables on server startup ([#161](https://github.com/Aiven-Open/mcp-aiven/issues/161)) ([c43799a](https://github.com/Aiven-Open/mcp-aiven/commit/c43799aef6dac32101e18731a168f7bb92b81a97))
* log the registered tool catalog at startup [EVERSQL-2013] ([#164](https://github.com/Aiven-Open/mcp-aiven/issues/164)) ([61eb15a](https://github.com/Aiven-Open/mcp-aiven/commit/61eb15a5ed07926c4c1dddffd2c6ac94be943767))

## [1.15.1](https://github.com/Aiven-Open/mcp-aiven/compare/v1.15.0...v1.15.1) (2026-08-04)


### Bug Fixes

* sanitize X-MCP-Client header to first product token ([#160](https://github.com/Aiven-Open/mcp-aiven/issues/160)) ([c0ae532](https://github.com/Aiven-Open/mcp-aiven/commit/c0ae53218eea1c7d11c7868a98f04de8b6b51f24))
* send project_vpc_id null on app deploy unless user requests VPC ([#158](https://github.com/Aiven-Open/mcp-aiven/issues/158)) ([19b9eb7](https://github.com/Aiven-Open/mcp-aiven/commit/19b9eb73f3361b937cb7359e0e6af253fadfd19d))

## [1.15.0](https://github.com/Aiven-Open/mcp-aiven/compare/v1.14.6...v1.15.0) (2026-07-23)


### Features

* move pg read and write to use pg-editor/run-query ([28ef835](https://github.com/Aiven-Open/mcp-aiven/commit/28ef8351c10ceef1018092efd2769914d37806d6))

## [1.14.6](https://github.com/Aiven-Open/mcp-aiven/compare/v1.14.5...v1.14.6) (2026-07-22)


### Bug Fixes

* remove assistant-directed instructions from tool descriptions ([#153](https://github.com/Aiven-Open/mcp-aiven/issues/153)) ([e6d4a8d](https://github.com/Aiven-Open/mcp-aiven/commit/e6d4a8df7a0486ac248f89580e2fdde312a18312))

## [1.14.5](https://github.com/Aiven-Open/mcp-aiven/compare/v1.14.4...v1.14.5) (2026-07-20)


### Bug Fixes

* enhance model armor input scanning ([#150](https://github.com/Aiven-Open/mcp-aiven/issues/150)) ([527c5f3](https://github.com/Aiven-Open/mcp-aiven/commit/527c5f3d148e8ce47be43b10cf9ec40c97553364))
* model armor security scanning tests ([#151](https://github.com/Aiven-Open/mcp-aiven/issues/151)) ([a04a1fe](https://github.com/Aiven-Open/mcp-aiven/commit/a04a1fe635dbe147f03de1f1cb5681b194b9e77d))

## [1.14.4](https://github.com/Aiven-Open/mcp-aiven/compare/v1.14.3...v1.14.4) (2026-07-19)


### Bug Fixes

* align with openaid review requests ([#148](https://github.com/Aiven-Open/mcp-aiven/issues/148)) ([8fabdb5](https://github.com/Aiven-Open/mcp-aiven/commit/8fabdb5dd7909d68f7913df14723973ca00dfd93))

## [1.14.3](https://github.com/Aiven-Open/mcp-aiven/compare/v1.14.2...v1.14.3) (2026-07-14)


### Bug Fixes

* aiven mcp submission to codex ([#147](https://github.com/Aiven-Open/mcp-aiven/issues/147)) ([b45dd2b](https://github.com/Aiven-Open/mcp-aiven/commit/b45dd2b08fd3100e9958f040e092b55861216fa8))
* reflect write_allowlist in read-only mode instructions ([#145](https://github.com/Aiven-Open/mcp-aiven/issues/145)) ([2e4596c](https://github.com/Aiven-Open/mcp-aiven/commit/2e4596c1d7ace1c1ec6d3bb2dcee2c726b30310a))

## [1.14.2](https://github.com/Aiven-Open/mcp-aiven/compare/v1.14.1...v1.14.2) (2026-07-09)


### Bug Fixes

* revert npm version ([#143](https://github.com/Aiven-Open/mcp-aiven/issues/143)) ([11b33ca](https://github.com/Aiven-Open/mcp-aiven/commit/11b33ca9fe614f3d72b36b3460057f57b7d01337))

## [1.14.1](https://github.com/Aiven-Open/mcp-aiven/compare/v1.14.0...v1.14.1) (2026-07-09)


### Bug Fixes

* bound aiven_service_list fan-out and drop broken pagination ([#130](https://github.com/Aiven-Open/mcp-aiven/issues/130)) ([fd52727](https://github.com/Aiven-Open/mcp-aiven/commit/fd5272738655490752993e155ef6e75553e28c19))

## [1.14.0](https://github.com/Aiven-Open/mcp-aiven/compare/v1.13.0...v1.14.0) (2026-07-09)


### Features

* add write_allowlist to re-enable specific write tools in read-only mode ([#141](https://github.com/Aiven-Open/mcp-aiven/issues/141)) ([2120184](https://github.com/Aiven-Open/mcp-aiven/commit/21201847a91be8bfa307572c92ffa939a3cbb7cf))
* integrate security scan tool for inputs and outputs ([#131](https://github.com/Aiven-Open/mcp-aiven/issues/131)) ([093195f](https://github.com/Aiven-Open/mcp-aiven/commit/093195f70a55984217008b07cae1413664d28812))


### Bug Fixes

* improve logging for output trim warnings ([#139](https://github.com/Aiven-Open/mcp-aiven/issues/139)) ([771f4be](https://github.com/Aiven-Open/mcp-aiven/commit/771f4be4c046785a010a0b0c5363d0e28d142946))
* redact PII and secrets from reasoning field before egress ([#127](https://github.com/Aiven-Open/mcp-aiven/issues/127)) ([9a66603](https://github.com/Aiven-Open/mcp-aiven/commit/9a666032ab28c87f703cdf09ab75283f4431c2b2))

## [1.13.0](https://github.com/Aiven-Open/mcp-aiven/compare/v1.12.0...v1.13.0) (2026-06-25)


### Features

* unify build logs into service logs tool via log_type param ([#137](https://github.com/Aiven-Open/mcp-aiven/issues/137)) ([8812ae0](https://github.com/Aiven-Open/mcp-aiven/commit/8812ae02e34a4ca2c557ee8cfed56c64dc4756cb))

## [1.12.0](https://github.com/Aiven-Open/mcp-aiven/compare/v1.11.2...v1.12.0) (2026-06-25)


### Features

* add server.json for mcp official registry ([#135](https://github.com/Aiven-Open/mcp-aiven/issues/135)) ([4c86c63](https://github.com/Aiven-Open/mcp-aiven/commit/4c86c63b3f12a434b0b5c4ddb5b00e34638fea03))

## [1.11.2](https://github.com/Aiven-Open/mcp-aiven/compare/v1.11.1...v1.11.2) (2026-06-24)


### Bug Fixes

* allow_secrets in stdio mode ([#134](https://github.com/Aiven-Open/mcp-aiven/issues/134)) ([fa4111a](https://github.com/Aiven-Open/mcp-aiven/commit/fa4111a79221942e1178cfc361f20e3482610f43))
* disable connection info tool in read-only mode ([#126](https://github.com/Aiven-Open/mcp-aiven/issues/126)) ([f31c3d7](https://github.com/Aiven-Open/mcp-aiven/commit/f31c3d7c3d8dc3a837f37b4bb3c120fbd55d4032))
* increase rate limit ([#133](https://github.com/Aiven-Open/mcp-aiven/issues/133)) ([936765a](https://github.com/Aiven-Open/mcp-aiven/commit/936765a559a950497f2d559fdae3bb7b8c538ca0))

## [1.11.1](https://github.com/Aiven-Open/mcp-aiven/compare/v1.11.0...v1.11.1) (2026-06-21)


### Bug Fixes

* redact mid-string credential URIs ([#123](https://github.com/Aiven-Open/mcp-aiven/issues/123)) ([0f14022](https://github.com/Aiven-Open/mcp-aiven/commit/0f1402208f0fc57875f72c8224a48e2c8b259665))

## [1.11.0](https://github.com/Aiven-Open/mcp-aiven/compare/v1.10.0...v1.11.0) (2026-06-18)


### Features

* add aiven_service_connection_info tool gated by allow_secrets ([#121](https://github.com/Aiven-Open/mcp-aiven/issues/121)) ([73d8d3a](https://github.com/Aiven-Open/mcp-aiven/commit/73d8d3a6ebfcb141ce5955f4fb042c986c7d79af))

## [1.10.0](https://github.com/Aiven-Open/mcp-aiven/compare/v1.9.2...v1.10.0) (2026-06-18)


### Features

* add aiven_application_build_logs_get tool ([#116](https://github.com/Aiven-Open/mcp-aiven/issues/116)) ([0ecde0e](https://github.com/Aiven-Open/mcp-aiven/commit/0ecde0e4a0e305c22684938e819bb1fbe71b4eea))


### Bug Fixes

* aiven marketplace urls documentation ([#117](https://github.com/Aiven-Open/mcp-aiven/issues/117)) ([cc0764c](https://github.com/Aiven-Open/mcp-aiven/commit/cc0764ce3241b7a7c93377b9678286b5e0e0748b))

## [1.9.2](https://github.com/Aiven-Open/mcp-aiven/compare/v1.9.1...v1.9.2) (2026-06-17)


### Bug Fixes

* doubled /mcp host ([#119](https://github.com/Aiven-Open/mcp-aiven/issues/119)) ([2f4a203](https://github.com/Aiven-Open/mcp-aiven/commit/2f4a2034301bfd74e619efe4e5ed22dfc4591ef6))

## [1.9.1](https://github.com/Aiven-Open/mcp-aiven/compare/v1.9.0...v1.9.1) (2026-06-17)


### Bug Fixes

* support marketplace mcp authorization ([#114](https://github.com/Aiven-Open/mcp-aiven/issues/114)) ([ad43a06](https://github.com/Aiven-Open/mcp-aiven/commit/ad43a06f694294abbaa588030b39809e39a588b4))
* use fileURLToPath for Windows-compatible manifest path resolution ([#110](https://github.com/Aiven-Open/mcp-aiven/issues/110)) ([4459523](https://github.com/Aiven-Open/mcp-aiven/commit/4459523aa9a97c51052625b49375bc2056f188e4)), closes [#109](https://github.com/Aiven-Open/mcp-aiven/issues/109)

## [1.9.0](https://github.com/Aiven-Open/mcp-aiven/compare/v1.8.2...v1.9.0) (2026-06-17)


### Features

* adapt to new app service credential integration format ([#98](https://github.com/Aiven-Open/mcp-aiven/issues/98)) ([3f19431](https://github.com/Aiven-Open/mcp-aiven/commit/3f194313b30f957e8e33c9c7bf5d00b3babb6939))

## [1.8.2](https://github.com/Aiven-Open/mcp-aiven/compare/v1.8.1...v1.8.2) (2026-06-14)


### Bug Fixes

* reject conflicting kafka connector fields when source_service is set ([#111](https://github.com/Aiven-Open/mcp-aiven/issues/111)) ([64ef013](https://github.com/Aiven-Open/mcp-aiven/commit/64ef01300f187b275924513a9a0fe73202ba6579))

## [1.8.1](https://github.com/Aiven-Open/mcp-aiven/compare/v1.8.0...v1.8.1) (2026-06-09)


### Bug Fixes

* default include_secrets ([#107](https://github.com/Aiven-Open/mcp-aiven/issues/107)) ([a49d118](https://github.com/Aiven-Open/mcp-aiven/commit/a49d118c43c6f890f2bb153b19f1f85b89e6240d))

## [1.8.0](https://github.com/Aiven-Open/mcp-aiven/compare/v1.7.1...v1.8.0) (2026-06-02)


### Features

* add severity filter to service logs tool ([#99](https://github.com/Aiven-Open/mcp-aiven/issues/99)) ([992617f](https://github.com/Aiven-Open/mcp-aiven/commit/992617fdd10814ec0f0a5f484f6f4854811ba71b))

## [1.7.1](https://github.com/Aiven-Open/mcp-aiven/compare/v1.7.0...v1.7.1) (2026-06-01)


### Bug Fixes

* **descriptions:** correct cross-tool refs, restore plan-gate summaries, ground new descriptions in OpenAPI [EVERSQL-1822] ([#97](https://github.com/Aiven-Open/mcp-aiven/issues/97)) ([be2df18](https://github.com/Aiven-Open/mcp-aiven/commit/be2df184309479277590fb472c2dfeb496c5fb5c))

## [1.7.0](https://github.com/Aiven-Open/mcp-aiven/compare/v1.6.0...v1.7.0) (2026-05-27)


### Features

* add opt-in Sentry integration for error tracking and logging ([#88](https://github.com/Aiven-Open/mcp-aiven/issues/88)) ([1f56fa0](https://github.com/Aiven-Open/mcp-aiven/commit/1f56fa04b22060d03080a764a5f52e46510dc784))

## [1.6.0](https://github.com/Aiven-Open/mcp-aiven/compare/v1.5.0...v1.6.0) (2026-05-25)


### Features

* **redeploy:** add optional branch param to aiven_application_redeploy ([#89](https://github.com/Aiven-Open/mcp-aiven/issues/89)) ([ed00551](https://github.com/Aiven-Open/mcp-aiven/commit/ed005519c2542d1c92015b655d35a75a84765a9e))

## [1.5.0](https://github.com/Aiven-Open/mcp-aiven/compare/v1.4.0...v1.5.0) (2026-05-25)


### Features

* rate limit behind load balancer ([#91](https://github.com/Aiven-Open/mcp-aiven/issues/91)) ([da32fc3](https://github.com/Aiven-Open/mcp-aiven/commit/da32fc398e88244fba13ebfe4c6108a2b58129b1))

## [1.4.0](https://github.com/Aiven-Open/mcp-aiven/compare/v1.3.3...v1.4.0) (2026-05-18)


### Features

* mcp maintenance mode ([#85](https://github.com/Aiven-Open/mcp-aiven/issues/85)) ([45e52cf](https://github.com/Aiven-Open/mcp-aiven/commit/45e52cf78bcdf0cd5d648a1ba5efd4861ba13cf8))


### Bug Fixes

* add IP-keyed rate limit ([#83](https://github.com/Aiven-Open/mcp-aiven/issues/83)) ([fe2ef14](https://github.com/Aiven-Open/mcp-aiven/commit/fe2ef14bbbca189f8c57103493faeda15138b302))

## [1.3.3](https://github.com/Aiven-Open/mcp-aiven/compare/v1.3.2...v1.3.3) (2026-05-17)


### Bug Fixes

* remove invalid cache: false from setup-node ([#81](https://github.com/Aiven-Open/mcp-aiven/issues/81)) ([7029863](https://github.com/Aiven-Open/mcp-aiven/commit/70298632fe1b51def9ac4258fad1e76ef88ea9f4))

## [1.3.2](https://github.com/Aiven-Open/mcp-aiven/compare/v1.3.1...v1.3.2) (2026-05-17)


### Bug Fixes

* move npm publish into release workflow ([#79](https://github.com/Aiven-Open/mcp-aiven/issues/79)) ([ac220f7](https://github.com/Aiven-Open/mcp-aiven/commit/ac220f761246d4e8b96d16e293cf8eee9c4022ed))

## [1.3.1](https://github.com/Aiven-Open/mcp-aiven/compare/v1.3.0...v1.3.1) (2026-05-17)


### Bug Fixes

* invalid secrets references in release and publish workflows ([#77](https://github.com/Aiven-Open/mcp-aiven/issues/77)) ([372c474](https://github.com/Aiven-Open/mcp-aiven/commit/372c47494f6c3a19366fa1e4fe32e6e786c23e40))
* limit large fields max size ([#71](https://github.com/Aiven-Open/mcp-aiven/issues/71)) ([450e3c1](https://github.com/Aiven-Open/mcp-aiven/commit/450e3c1539ad2fdbdea75e105ed7de2e0554c2ec))

## [1.3.0](https://github.com/Aiven-Open/mcp-aiven/compare/v1.2.0...v1.3.0) (2026-05-17)


### Features

* adopt semantic-release for automated versioning and npm publishing ([#67](https://github.com/Aiven-Open/mcp-aiven/issues/67)) ([f4d0dad](https://github.com/Aiven-Open/mcp-aiven/commit/f4d0dad2cf9d1b995a9bef9ac2ae966cdcfdb970))
* migrate from semantic-release to release-please ([#70](https://github.com/Aiven-Open/mcp-aiven/issues/70)) ([e6b744a](https://github.com/Aiven-Open/mcp-aiven/commit/e6b744ae7eb2909e39a0ecf3c98ed1b70f925d12))
* modify destructive tools [EVERSQL-1812] ([#73](https://github.com/Aiven-Open/mcp-aiven/issues/73)) ([a18593f](https://github.com/Aiven-Open/mcp-aiven/commit/a18593f912c42b7ff1979f41f1bae02668f6f822))


### Bug Fixes

* parse release-please PR output as JSON for Slack notification ([#76](https://github.com/Aiven-Open/mcp-aiven/issues/76)) ([24c99d4](https://github.com/Aiven-Open/mcp-aiven/commit/24c99d405d53da38f4f94e81566cfad45586da40))
* postpone json parsing to after auth ([#72](https://github.com/Aiven-Open/mcp-aiven/issues/72)) ([71a7040](https://github.com/Aiven-Open/mcp-aiven/commit/71a7040497a71a7f35fd7d3998d0a109f678e23f))
* release-please workflow failing ([#74](https://github.com/Aiven-Open/mcp-aiven/issues/74)) ([2eff5c8](https://github.com/Aiven-Open/mcp-aiven/commit/2eff5c80c3fef389e075c2a37bc6401ece6584db))
