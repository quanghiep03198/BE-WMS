USE wuerp_vnrd;

SET ANSI_NULLS ON;


GO
SET QUOTED_IDENTIFIER ON;


GO
CREATE TABLE [dbo].[ta_shoestylecolor] (
	[keyid]					INT				NOT NULL,
	[isactive]				CHAR (1)			NOT NULL,
	[created]				DATETIME			NOT NULL,
	[user_code_created]	NVARCHAR (20)	NULL,
	[user_name_created]	NVARCHAR (50)	NULL,
	[updated]				DATETIME			NULL,
	[user_code_updated]	NVARCHAR (20)	NULL,
	[user_name_updated]	NVARCHAR (50)	NULL,
	[shoestyle_templink]	NVARCHAR (20)	NOT NULL,
	[shoestyle_code]		NVARCHAR (50)	NULL,
	[bs_id]					NVARCHAR (20)	NULL,
	[shoestyle_codecust]	NVARCHAR (50)	NULL,
	[shoestyle_namecust]	NVARCHAR (100)	NULL,
	[remark]					NTEXT				NULL,
	[sync_date]				DATETIME			NULL
) ON [PRIMARY] TEXTIMAGE_ON [PRIMARY];