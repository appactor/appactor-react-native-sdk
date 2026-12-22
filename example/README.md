# AppActor React Native Example

This app exercises the React Native AppActor wrapper against the real native iOS and Android bridges.

## Prerequisites

- Node `24.13` (see `.nvmrc`)
- Yarn `4+`
- Xcode 26 with Swift Package Manager
- Android Studio plus JDK `17` for Android builds

## Setup

From the repository root:

```sh
yarn install
```

Set your public API key in [`example/src/App.tsx`](src/App.tsx):

```ts
const EXAMPLE_API_KEY = 'pk_YOUR_PUBLIC_API_KEY';
```

## Run iOS

The Xcode project uses Swift Package Manager. From the repository root, run:

```sh
cd example
yarn react-native spm update
yarn ios
```

The [CLI configuration](react-native.config.js) registers the iOS bridge for code generation.
SwiftPM resolves the native AppActor SDK from [Package.swift](../Package.swift).

## Run Android

Make sure JDK `17` is installed and available on `PATH`, then run:

```sh
cd example
yarn android
```

## What This Example Covers

- auto-bootstrap configure, reset, and full snapshot refresh
- log in and log out
- identity reads
- customer info refresh
- offerings fetch
- structured customer/offering/config/ASA summaries plus raw JSON inspection
- restore purchases
- sync purchases
- deprecated quiet sync alias
- drain receipt queue and refresh customer
- remote configs and experiment assignment
- ASA diagnostics on iOS
- pending ASA helper reads on iOS
- offer-code redemption on iOS
- promoted purchase-intent handling on iOS
- storefront query
- purchase event logging
- purchase buttons for the current offering packages
