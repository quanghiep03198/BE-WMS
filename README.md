# Backend WMS

[![Quality Gate Status](https://sonarcloud.io/api/project_badges/measure?project=quanghiep03198_BE-WMS&metric=alert_status)](https://sonarcloud.io/summary/new_code?id=quanghiep03198_BE-WMS)

[![SonarCloud](https://sonarcloud.io/images/project_badges/sonarcloud-black.svg)](https://sonarcloud.io/summary/new_code?id=quanghiep03198_BE-WMS)

## About

The WMS backend provides APIs for managing warehouses, products, and inbound, outbound, and transfer operations.
The system supports inventory tracking, RFID, user management, and operational reporting.

## Table of Contents

- [Features](#features)
- [Technologies Stack](#technologies-stack)
- [Getting Started](#getting-started)
- [Configuration](#configuration)
- [Running the Application](#running-the-application)
- [Contributing](#contributing)
- [License](#license)

## Features

- Product catalog and inventory tracking
- Inbound and outbound stock management
- RFID-based item tracking
- User and role management
- Audit logs for warehouse activities
- Multi-language support for warehouse operations
- Reporting and analytics for inventory and warehouse performance
- Support for multiple warehouses and locations
- Stocktaking and inventory adjustment workflows
- Order processing and fulfillment

## Technologies Stack

![TypeScript](https://img.shields.io/badge/typescript-%23007ACC.svg?style=for-the-badge&logo=typescript&logoColor=white)
![NodeJS](https://img.shields.io/badge/node.js-6DA55F?style=for-the-badge&logo=node.js&logoColor=white)
![NestJS](https://img.shields.io/badge/nestjs-%23E0234E.svg?style=for-the-badge&logo=nestjs&logoColor=white)
![Fastify](https://img.shields.io/badge/fastify-%23000000.svg?style=for-the-badge&logo=fastify&logoColor=white)
![JWT](https://img.shields.io/badge/JWT-black?style=for-the-badge&logo=JSON%20web%20tokens)
![Socket.io](https://img.shields.io/badge/Socket.io-black?style=for-the-badge&logo=socket.io&badgeColor=010101)
![Zod](https://img.shields.io/badge/zod-%233068b7.svg?style=for-the-badge&logo=zod&logoColor=white)
![TypeORM](https://img.shields.io/badge/TypeORM-FE0803.svg?style=for-the-badge&logo=typeorm&logoColor=white)
![MicrosoftSQLServer](https://img.shields.io/badge/Microsoft%20SQL%20Server-CC2927?style=for-the-badge&logo=microsoft%20sql%20server&logoColor=white)
![MongoDB](https://img.shields.io/badge/MongoDB-%234ea94b.svg?style=for-the-badge&logo=mongodb&logoColor=white)
![Redis](https://img.shields.io/badge/redis-%23DD0031.svg?style=for-the-badge&logo=redis&logoColor=white)
![BullMQ](https://img.shields.io/badge/bullmq-%230f172a.svg?style=for-the-badge)
![Jest](https://img.shields.io/badge/-jest-%23C21325?style=for-the-badge&logo=jest&logoColor=white)
![Sentry](https://img.shields.io/badge/sentry-%23362D59.svg?style=for-the-badge&logo=sentry&logoColor=white)
![SonarQube](https://img.shields.io/badge/SonarQube-black?style=for-the-badge&logo=sonarqube&logoColor=4E9BCD)
![Prometheus](https://img.shields.io/badge/Prometheus-E6522C?style=for-the-badge&logo=Prometheus&logoColor=white)
![Grafana](https://img.shields.io/badge/grafana-%23F46800.svg?style=for-the-badge&logo=grafana&logoColor=white)
![PM2](https://img.shields.io/badge/pm2-%2340029c?style=for-the-badge&logo=pm2&logoColor=%23fafafa)
![Docker](https://img.shields.io/badge/docker-%230db7ed.svg?style=for-the-badge&logo=docker&logoColor=white)
![GitHub Actions](https://img.shields.io/badge/github%20actions-%232671E5.svg?style=for-the-badge&logo=githubactions&logoColor=white)

## Getting Started

### Prerequisites

Before you begin, ensure you have the following installed:

- **Node.js** (v20.19+ or v22.12+)
- **SQL Server** (Local or remote instance)
- **MongoDB Replication set** (Local or remote instance)
- **Redis 7.x or higher** (Local or remote instance)
- **NPM** or **PNPM**

If you are confusing about NestJS (A progressive NodeJS Framework), we already wrote a [documentation](./docs/@framework/nestjs.md) about **NestJS** for **absolute beginner** to provide you crucial knowledgement about this framework, you might need to checkout [Official NestJS Documentation](https://nestjs.com/) as well.

### Folder Structure

```
├── .compodoc/
├── .github/
│   └── workflows
│       └── cicd.yml
├── .husky/
├── .vscode/
├── docs/
├── logs/
├── node_modules/
├── infrastructure/
├── src/
│   ├── common/
│   │   ├── constants/
│   │   ├── decorators/
│   │   ├── filters/
│   │   ├── helper/
│   │   ├── interceptors/
│   │   ├── pipes/
│   │   ├── types/
│   │   ├── interceptors/
│   │   └── utils/
│   ├── configs/
│   │   ├── app.config.ts
│   │   └── app.config.validator.ts
│   ├── databases/
│   │   ├── constants/
│   │   ├── migrations/
│   │   ├── seeds/
│   │   ├── transformers/
│   │   ├── data-source.ts
│   │   ├── database.module.ts
│   │   └── seed.ts
│   ├── events/
│   │   └── event.gateway.ts
│   ├── generated/
│   │   └── i18n.generated.ts
│   ├── i18n/
│   │   ├── cn/
│   │   ├── en/
│   │   └── vi/
│   ├── jobs/
│   │   └── rotate-log.job.ts
│   ├── redis/
│   │   ├── constants/
│   │   ├── redis.module.ts
│   │   └── redis.service.ts
│   ├── modules/
│   │   ├── auth/
│   │   ├── users/
│   │   ├── rfid/
│   │   └── ...
│   ├── app.module.ts
│   ├── app.controller.ts
│   ├── main.ts
│   └── ...
├── test/
├── .env.example
├── commitlint.config.js
├── docker-compose.yaml
├── Dockerfile
├── ecosystem.config.cjs
├── nest-cli.json
├── package.json
├── pnpm-lock.yaml
├── sonar-project.properties
├── tsconfig.build.json
├── tsconfig.json
├── webpack.config.js
└── ...
```

### Installation

1. Clone the repository:

```pwsh
git clone https://github.com/quanghiep03198/BE-WMS.git <dir_name>

cd <dir_name>
```

2. Install the dependencies:

```pwsh
 pnpm install
```

3. Set up your SQL Server and Redis instances.

### Configuration

The application uses environment variables for configuration. Create a .env file in the root of the project and add the following environment variables from _env.example_:

```pwsh
cp .env.example .env
```

### Database Migration

To initialize the database schema using TypeORM, run:

```pwsh
pnpm typeorm-migration:run
```

To migrate data from SQL Server to MongoDB see the [migration documentation](migrations/README.md).

This will create the necessary tables and relationships in SQL Server.

### Running the Application

To start the development server:

```pwsh
pnpm dev
```

The API will now be available at http://localhost:3001.

To run the production build with Bun under PM2, make sure `pm2` are on `PATH` for the account running PM2 (including self-hosted deployment runners):

```pwsh
pnpm build
pm2 start ecosystem.config.cjs
```

### Running with Docker

The Compose stack includes the NestJS API (run by PM2), a MongoDB replica set
(primary, secondary, arbiter) and Redis. **SQL Server is not included** and
must be running separately.

**Prerequisites:** Docker with Docker Compose v2. Ports `3001`, `6379`,
`27017`, `27018` and `27019` must be free.

1. Create the `.env` file from the example:

```pwsh
cp .env.example .env
```

Then set at least these values:

```env
HOST=0.0.0.0
REDIS_PASSWORD=your_redis_password
```

If SQL Server runs on the host machine, use `host.docker.internal` as its
hostname instead of `localhost`.

2. Build and start the stack:

```pwsh
docker compose up -d --build
```

3. Verify that everything is running:

```pwsh
docker compose ps -a
docker compose logs mongo-init
docker compose logs -f node
```

`mongo-init` initializes the replica set and then exits with code `0`. This is
expected. The API is available at http://localhost:3001.

#### Common commands

| Command                             | Description                            |
| ----------------------------------- | -------------------------------------- |
| `docker compose up -d --build node` | Rebuild the API after changes          |
| `docker compose up -d`              | Apply changes made to `.env`           |
| `docker compose exec node pm2 list` | Show the PM2 process status            |
| `docker compose down`               | Stop the stack and keep the data       |
| `docker compose down -v`            | Stop the stack and **delete all data** |

#### Connecting to MongoDB from the host

Add this line to your `hosts` file:

```
127.0.0.1 mongo-primary mongo-secondary mongo-arbiter
```

Then connect with:

```
mongodb://mongo-primary:27017,mongo-secondary:27018/data_warehouse?replicaSet=rs0
```

> MongoDB runs without authentication, so its ports are bound to `127.0.0.1`
> only. Do not expose them to the network.

### Show documentation for the Application

To view project code structure with Compodoc, open your terminal and run the below command

```pwsh
pnpm compodoc
```

### RFID Lab

To test scanning EPC without RFID device, open your terminal and run the below command

```pwsh
pnpm start:devtools
```

### Running Tests

To run the unit tests:

```pwsh
pnpm test
```

### System & Deployment Design

About system design, see the [system design documentation](docs/system-design.md).

## Contribution

We welcome contributions to this project. If you'd like to contribute, please follow these steps:

1. Fork the repository.
2. Create a new branch for your feature or bug fix.
3. Make your changes and commit them with clear messages.
4. Push your changes to your forked repository.
5. Open a pull request against the `develop` branch of the main repository.

## Branching Strategy

- **main**: Production-ready code.
- **develop**: Development branch for the next release.
- **staging**: Pre-production branch for testing before merging into main.
- **feat/\***: Developing feature branch
- **fix/\***: Needed fix branch

Create a feature branch for any new features or bug fixes.

## License

This project is proprietary and confidential.
Copyright (c) 2026 GreenLand International. All Rights Reserved.
