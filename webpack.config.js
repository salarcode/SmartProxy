const path = require('path');
const decompressPromise = import('@xhmikosr/decompress').then(m => m.default);
const CopyPlugin = require('copy-webpack-plugin');

/** Removes the *.LICENSE.txt files terser extracts during minification */
const removeLicenseFilesPlugin = {
  apply(compiler) {
    compiler.hooks.thisCompilation.tap('RemoveLicenseFiles', compilation => {
      compilation.hooks.processAssets.tap(
        { name: 'RemoveLicenseFiles', stage: compiler.webpack.Compilation.PROCESS_ASSETS_STAGE_REPORT },
        assets => {
          for (const name of Object.keys(assets)) {
            if (name.endsWith('.LICENSE.txt'))
              compilation.deleteAsset(name);
          }
        });
    });
  }
};

if (process.env.NODE_ENV == null) {
  process.env.NODE_ENV = 'development';
}
const ENV = process.env.ENV = process.env.NODE_ENV;

let plugins = [
  removeLicenseFilesPlugin,
  new CopyPlugin({
    patterns: [
      {
        from: './src/_locales/', to: '_locales',
        globOptions: {
          ignore: ['**/default-messages.json']
        }
      },
      { from: './src/icons', to: 'icons' },
      {
        from: './src/ui', to: 'ui',
        globOptions: {
          ignore: ['**/code/*', '**/*.zip']
        }
      },
      { from: './src/assets', to: 'assets' }
    ]
  })
];

const unzipPromise = decompressPromise.then(decompress => decompress('src/ui/js/libs-unzip-before-build.zip', 'src/ui/js/'));

module.exports = function (args) {

  let browserType = args["browser"] || "chrome";
  let isDev = args["dev"] || false;
  let coreIsServiceWorker = args["service_worker"] || false;
  plugins.push(new CopyPlugin({
    patterns: [
      { from: `./src/manifest-${browserType}.json`, to: 'manifest.json' }
    ]
  }));

  let codeEntries = {
    'core': [],
    'ui/code/popup': ['./src/ui/code/popup.ts', `./src/core/browsers/${browserType}.ts`],
    'ui/code/proxyable': ['./src/ui/code/proxyable.ts', `./src/core/browsers/${browserType}.ts`],
    'ui/code/settingsPage': ['./src/ui/code/settingsPage.ts', `./src/core/browsers/${browserType}.ts`],
  };
  if (coreIsServiceWorker) {
    codeEntries["core"] = [`./src/core/browsers/${browserType}.ts`, './src/core/ServiceWorker/CoreServiceWorker.ts']
  }
  else {
    codeEntries["core"] = [`./src/core/browsers/${browserType}.ts`, './src/core/Core.ts',]
  }

  console.info("Building for", browserType, 'isDev=' + isDev);

  return unzipPromise.then(() => {
    return {
      mode: ENV,
      entry: codeEntries,
      devtool: isDev ? 'inline-source-map' : false,
      module: {
        rules: [
          {
            test: /\.tsx?$/,
            use: {
              loader: 'ts-loader',
              options: {
                onlyCompileBundledFiles: true
              }
            },
            exclude: /node_modules/
          }
        ]
      },
      resolve: {
        extensions: ['.ts', '.js']
      },
      output: {
        filename: '[name].js',
        path: path.resolve(__dirname, 'build' + (isDev ? '-' + browserType : '')),
        // exclude the assets folder from being cleaned
        clean: { keep: /^assets[\\/]/ },
      },
      optimization: {
        minimize: !isDev,
        minimizeOptions: {
          // webpack 5.111+ minifies HTML/CSS assets by default
          html: false
        }
      },
      plugins: plugins
    }
  });
};