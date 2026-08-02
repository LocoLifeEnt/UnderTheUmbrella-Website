#!/usr/bin/env node
const puppeteer = require('puppeteer-core');

const baseUrl = process.env.UDA_BASE_URL || 'http://127.0.0.1:4173';
const chrome = process.env.CHROME_PATH || 'C:/Program Files/Googl...[truncated]