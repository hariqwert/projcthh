module.exports = {
  apps: [
    {
      name: 'stalker-pro',
      script: 'node',
      args: '--import tsx server.ts',
      cwd: __dirname,
      instances: 1,
      autorestart: true,
      watch: false,
      max_memory_restart: '1500M',
      env: {
        NODE_ENV: 'production',
        PORT: 3000
      }
    }
  ]
};
