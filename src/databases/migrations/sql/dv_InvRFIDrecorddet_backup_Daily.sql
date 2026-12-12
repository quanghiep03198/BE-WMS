USE DV_DATA_LAKE;

SET ANSI_NULLS ON;


GO
SET QUOTED_IDENTIFIER ON;


GO
CREATE TABLE [dbo].[dv_InvRFIDrecorddet_backup_Daily] (
	[keyid]					INT					IDENTITY (1, 1) NOT NULL,
	[isactive]				CHAR (1)				NOT NULL,
	[created]				DATETIME				NOT NULL,
	[user_code_created]	NVARCHAR (20)		NULL,
	[user_name_created]	NVARCHAR (50)		NULL,
	[updated]				DATETIME				NULL,
	[user_code_updated]	NVARCHAR (20)		NULL,
	[user_name_updated]	NVARCHAR (50)		NULL,
	[stationNO]				NVARCHAR (50)		NULL,
	[FC_server_code]		NVARCHAR (20)		NULL,
	[record_time]			DATETIME				NOT NULL,
	[EPC_Code]				NVARCHAR (50)		NOT NULL,
	[mo_no]					NVARCHAR (20)		NULL,
	[po]						NVARCHAR (255)		NULL,
	[size_code]				NVARCHAR (20)		NULL,
	[rfid_status]			NVARCHAR (20)		NULL,
	[rfid_use]				NVARCHAR (20)		NULL,
	[quantity]				NUMERIC (16, 4)	NOT NULL,
	[storage]				NVARCHAR (20)		NULL,
	[remark]					NVARCHAR (255)		NULL,
	[dept_code]				NVARCHAR (20)		NULL,
	[dept_name]				NVARCHAR (255)		NULL,
	[mo_no_actual]			NVARCHAR (20)		NULL,
	[station_suffix]		AS						(RIGHT([stationNO], (3))) PERSISTED
) ON [PRIMARY];


GO
CREATE CLUSTERED INDEX [IX_dv_InvRFIDrecorddet_backup_Daily_Clustered]
	ON [dbo].[dv_InvRFIDrecorddet_backup_Daily]([record_time] ASC) WITH (PAD_INDEX = ON, STATISTICS_NORECOMPUTE = OFF, SORT_IN_TEMPDB = OFF, DROP_EXISTING = OFF, ONLINE = OFF, ALLOW_ROW_LOCKS = ON, ALLOW_PAGE_LOCKS = ON, FILLFACTOR = 80, OPTIMIZE_FOR_SEQUENTIAL_KEY = OFF)
	ON [PRIMARY];


GO
SET ANSI_PADDING ON;


GO
CREATE NONCLUSTERED INDEX [IX_InvRFIDrecorddet_mo_epc_time]
	ON [dbo].[dv_InvRFIDrecorddet_backup_Daily]([mo_no] ASC, [EPC_Code] ASC, [record_time] ASC)
	INCLUDE([rfid_status], [rfid_use], [station_suffix], [po], [size_code]) WITH (PAD_INDEX = ON, STATISTICS_NORECOMPUTE = OFF, SORT_IN_TEMPDB = OFF, DROP_EXISTING = OFF, ONLINE = OFF, ALLOW_ROW_LOCKS = ON, ALLOW_PAGE_LOCKS = ON, FILLFACTOR = 80, OPTIMIZE_FOR_SEQUENTIAL_KEY = OFF)
	ON [PRIMARY];


GO
SET ANSI_PADDING ON;


GO
CREATE NONCLUSTERED INDEX [IX_InvRFIDrecorddet_status_mo]
	ON [dbo].[dv_InvRFIDrecorddet_backup_Daily]([rfid_status] ASC, [mo_no] ASC, [EPC_Code] ASC) WITH (PAD_INDEX = ON, STATISTICS_NORECOMPUTE = OFF, SORT_IN_TEMPDB = OFF, DROP_EXISTING = OFF, ONLINE = OFF, ALLOW_ROW_LOCKS = ON, ALLOW_PAGE_LOCKS = ON, FILLFACTOR = 80, OPTIMIZE_FOR_SEQUENTIAL_KEY = OFF)
	ON [PRIMARY];


GO
SET ANSI_PADDING ON;


GO
CREATE NONCLUSTERED INDEX [IX_InvRFIDrecorddet_status_station]
	ON [dbo].[dv_InvRFIDrecorddet_backup_Daily]([rfid_status] ASC, [stationNO] ASC, [EPC_Code] ASC) WITH (PAD_INDEX = ON, STATISTICS_NORECOMPUTE = OFF, SORT_IN_TEMPDB = OFF, DROP_EXISTING = OFF, ONLINE = OFF, ALLOW_ROW_LOCKS = ON, ALLOW_PAGE_LOCKS = ON, FILLFACTOR = 80, OPTIMIZE_FOR_SEQUENTIAL_KEY = OFF)
	ON [PRIMARY];


GO
SET ANSI_PADDING ON;


GO
CREATE NONCLUSTERED INDEX [NonClusteredIndex-20250808-230140]
	ON [dbo].[dv_InvRFIDrecorddet_backup_Daily]([EPC_Code] ASC)
	INCLUDE([mo_no], [size_code], [po]) WITH (PAD_INDEX = ON, STATISTICS_NORECOMPUTE = OFF, SORT_IN_TEMPDB = OFF, DROP_EXISTING = OFF, ONLINE = OFF, ALLOW_ROW_LOCKS = OFF, ALLOW_PAGE_LOCKS = OFF, FILLFACTOR = 80, OPTIMIZE_FOR_SEQUENTIAL_KEY = OFF)
	ON [PRIMARY];


GO
SET ANSI_PADDING ON;


GO
CREATE NONCLUSTERED INDEX [NonClusteredIndex-20250810-141911]
	ON [dbo].[dv_InvRFIDrecorddet_backup_Daily]([po] ASC, [size_code] ASC)
	INCLUDE([rfid_status], [stationNO], [FC_server_code], [EPC_Code]) WITH (PAD_INDEX = ON, STATISTICS_NORECOMPUTE = OFF, SORT_IN_TEMPDB = OFF, DROP_EXISTING = OFF, ONLINE = OFF, ALLOW_ROW_LOCKS = ON, ALLOW_PAGE_LOCKS = ON, FILLFACTOR = 80, OPTIMIZE_FOR_SEQUENTIAL_KEY = OFF)
	ON [PRIMARY];


GO
ALTER TABLE [dbo].[dv_InvRFIDrecorddet_backup_Daily]
	ADD DEFAULT ('Y') FOR [isactive];


GO
ALTER TABLE [dbo].[dv_InvRFIDrecorddet_backup_Daily]
	ADD DEFAULT (getdate()) FOR [created];


GO
ALTER TABLE [dbo].[dv_InvRFIDrecorddet_backup_Daily]
	ADD DEFAULT ('A') FOR [rfid_status];


GO
ALTER TABLE [dbo].[dv_InvRFIDrecorddet_backup_Daily]
	ADD DEFAULT ('0') FOR [quantity];


GO
EXECUTE sys.sp_addextendedproperty @name = N'MS_Description', @value = N'mo_no actually', @level0type = N'SCHEMA', @level0name = N'dbo', @level1type = N'TABLE', @level1name = N'dv_InvRFIDrecorddet_backup_Daily', @level2type = N'COLUMN', @level2name = N'mo_no_actual';