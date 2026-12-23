module.exports = {
  apps: [
    {
      name: 'pie-drops',
      script: './src/index.js',
      cwd: __dirname,
      args: '--no-ui',
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      watch: false,
      windowsHide: true,
      max_restarts: 10,
      restart_delay: 5000,
      kill_timeout: 6000,
      shutdown_with_message: true,
      env: {
        NODE_ENV: 'production',
        PIEDROPS_PORT: '47821',
      },
    },
  ],
};
