USE DV_DATA_LAKE;

SET ANSI_NULLS ON;


GO
SET QUOTED_IDENTIFIER ON;


GO
CREATE TABLE [dbo].[dv_InvRFIDrecorddet] (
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
	[mo_no]					NVARCHAR (255)		NULL,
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
	[station_suffix]		AS						(RIGHT([stationNO], (3))) PERSISTED NOT NULL
) ON [PRIMARY];


GO
SET ANSI_PADDING ON;


GO
CREATE NONCLUSTERED INDEX [NonClusteredIndex-20250820-090904]
	ON [dbo].[dv_InvRFIDrecorddet]([po] ASC, [size_code] ASC)
	INCLUDE([rfid_status], [stationNO], [FC_server_code], [EPC_Code]) WITH (PAD_INDEX = OFF, STATISTICS_NORECOMPUTE = OFF, SORT_IN_TEMPDB = OFF, DROP_EXISTING = OFF, ONLINE = OFF, ALLOW_ROW_LOCKS = ON, ALLOW_PAGE_LOCKS = ON, OPTIMIZE_FOR_SEQUENTIAL_KEY = OFF)
	ON [PRIMARY];


GO
ALTER TABLE [dbo].[dv_InvRFIDrecorddet]
	ADD DEFAULT ('Y') FOR [isactive];


GO
ALTER TABLE [dbo].[dv_InvRFIDrecorddet]
	ADD DEFAULT (getdate()) FOR [created];


GO
ALTER TABLE [dbo].[dv_InvRFIDrecorddet]
	ADD DEFAULT ('0') FOR [quantity];


GO
EXECUTE sys.sp_addextendedproperty @name = N'MS_Description', @value = N'mo_no actually', @level0type = N'SCHEMA', @level0name = N'dbo', @level1type = N'TABLE', @level1name = N'dv_InvRFIDrecorddet', @level2type = N'COLUMN', @level2name = N'mo_no_actual';