Build project `kt-ledger` at /Users/tomashobza/code/synthetics/projects/kt-ledger (its own git repo).

Spec: a double-entry accounting ledger service in Kotlin + Spring Boot 3 (latest stable), Gradle Kotlin DSL multi-module build, Gradle wrapper committed, version catalog (gradle/libs.versions.toml), JDK 21 toolchain.
- `ledger-domain`: accounts (asset/liability/equity/income/expense), balanced journal entries, multi-currency with FX rates, BigDecimal money with currency-aware rounding, balances as-of a date, period close rules. Pure Kotlin, heavily unit tested (JUnit 5 + kotest assertions or AssertJ, mockk where needed).
- `ledger-persistence`: Postgres via Spring JDBC or jOOQ (not JPA if it fights you), Flyway migrations, optimistic locking, idempotency keys for posting entries.
- `ledger-api`: Spring Web REST API (accounts, post entries, balances, trial balance, CSV export), validation, problem+json errors, springdoc OpenAPI, Actuator health.
- Integration tests with Testcontainers Postgres (Docker via OrbStack locally; if Testcontainers can't find the socket, configure it in a way that also works unchanged on Linux CI, e.g. ~/.testcontainers.properties or env, not hardcoded in the build). docker compose for dev Postgres on host 5436.
- Quality: ktlint (Gradle plugin) and detekt, JaCoCo report. `./gradlew check` runs everything; `./gradlew build` produces the boot jar. Provide a Dockerfile using the jar.
Use: export JAVA_HOME=/opt/homebrew/opt/openjdk@21 PATH=/opt/homebrew/opt/openjdk@21/bin:$PATH
