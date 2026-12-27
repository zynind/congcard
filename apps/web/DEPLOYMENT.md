# Deployment Guide

## Server Rust

Railway menggunakan direktori `apps/server-rs` dari monorepo ini. Ikuti [panduan deployment server](../../DEPLOYMENT.md#railway-backend-appsserver-rs) untuk mengatur Dockerfile, pemeriksaan `/healthz`, dan `CORS_ORIGINS`.

## Frontend

The frontend is a static site. See the [deployment guide of the repository](../../DEPLOYMENT.md#frontend-appsweb).

After the frontend is live, add its domain to `CORS_ORIGINS` in Railway.

## Local Values

Copy `.env.example` into your local `.env` / `.env.local` file for local development. Configure production values in the Railway and Vercel dashboards.
